import { errorMessage, TranslatedError } from '@/i18n/errors'
import i18n from '@/i18n'
import type { DriveFile, DriveFileFull } from '@chorus/drive-protocol'
import { RevisionConflictError } from '@/storage/service'

export interface ContentSessionState {
  file: DriveFileFull
  dirty: boolean
  stale: boolean
  reloadKey: number
  busy: boolean
  error: string | null
  canOverwrite: boolean
  invalid: boolean
}

export interface ContentSessionOptions {
  read: () => Promise<DriveFileFull | null>
  write: (content: unknown, revision: number) => Promise<DriveFileFull | undefined>
  embedded?: boolean | undefined
}

export class InvalidContentError extends TranslatedError {
  constructor() {
    super(i18n.t('errors.invalidContent'))
    this.name = 'InvalidContentError'
  }
}

export class ContentSession {
  private state: ContentSessionState
  private revision: number
  private observedFile: DriveFileFull
  private editVersion = 0
  private pending = 0
  private eventRevision = 0
  private generation = 0
  private draft: unknown
  private chain: Promise<void> = Promise.resolve()
  private reading: Promise<void> = Promise.resolve()
  private loadingRemote = false
  private readonly listeners = new Set<() => void>()

  constructor(
    file: DriveFileFull,
    private readonly options: ContentSessionOptions
  ) {
    this.revision = file.contentRevision ?? 1
    this.observedFile = file
    this.draft = file.inlineContent
    this.state = {
      file,
      dirty: false,
      stale: false,
      reloadKey: 0,
      busy: false,
      error: null,
      canOverwrite: false,
      invalid: false,
    }
  }

  readonly snapshot = (): ContentSessionState => this.state
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private update(patch: Partial<ContentSessionState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  markDirty(content: unknown, reloadKey = this.state.reloadKey): void {
    if (reloadKey !== this.state.reloadKey) return
    this.editVersion += 1
    this.draft = content
    this.update({
      dirty: true,
      canOverwrite: content !== undefined,
      invalid: content === undefined,
    })
  }

  receive(file: DriveFile & { contentChanged: boolean }): void {
    if (this.options.embedded || file.id !== this.state.file.id || !file.contentChanged) return
    const revision = file.contentRevision ?? 0
    if (revision <= this.revision) return
    this.eventRevision = Math.max(this.eventRevision, revision)
    this.reconcile()
  }

  observe(file: DriveFileFull): void {
    if (file.id !== this.state.file.id) return
    this.remember(file)
    if (this.options.embedded) {
      this.update({ file: { ...file, inlineContent: this.state.file.inlineContent } })
      return
    }
    const revision = file.contentRevision ?? this.revision
    if (revision < this.revision) return
    if (revision === this.revision) {
      if ((file.revision ?? 0) >= (this.state.file.revision ?? 0)) {
        this.update({ file: { ...file, inlineContent: this.state.file.inlineContent } })
      }
      return
    }
    this.eventRevision = Math.max(this.eventRevision, revision)
    if (this.pending > 0 || this.state.dirty || this.state.stale) this.reconcile()
    else this.adopt(file)
  }

  flush(): Promise<void> {
    return this.state.dirty && !this.state.stale && this.draft !== undefined
      ? this.save(this.draft)
      : Promise.resolve()
  }

  private remember(file: DriveFileFull): void {
    const currentContent = this.observedFile.contentRevision ?? this.revision
    const incomingContent = file.contentRevision ?? this.revision
    if (
      incomingContent > currentContent ||
      (incomingContent === currentContent &&
        (file.revision ?? 0) >= (this.observedFile.revision ?? 0))
    ) {
      this.observedFile = file
    }
  }

  private withObservedMetadata(file: DriveFileFull): DriveFileFull {
    const observed = this.observedFile
    if (
      (observed.contentRevision ?? this.revision) === (file.contentRevision ?? this.revision) &&
      (observed.revision ?? 0) > (file.revision ?? 0)
    ) {
      return { ...observed, inlineContent: file.inlineContent }
    }
    return file
  }

  private invalidDraft(): boolean {
    return this.state.invalid || this.draft === undefined
  }

  private hold(error: string | null = null): void {
    this.update({ stale: true, error })
  }

  private adopt(incoming: DriveFileFull): void {
    this.remember(incoming)
    const file = this.withObservedMetadata(incoming)
    this.revision = file.contentRevision ?? this.revision
    this.draft = file.inlineContent
    this.generation += 1
    this.update({
      file,
      dirty: false,
      stale: false,
      error: null,
      canOverwrite: false,
      invalid: false,
      reloadKey: this.state.reloadKey + 1,
    })
  }

  private reconcile(): void {
    if (this.pending > 0 || this.loadingRemote || this.eventRevision <= this.revision) return
    if (this.state.dirty || this.state.stale) {
      this.hold()
      return
    }
    this.loadingRemote = true
    const edits = this.editVersion
    const generation = this.generation
    this.reading = this.options
      .read()
      .then((file) => {
        if (generation !== this.generation) return
        if (!file) throw new TranslatedError(i18n.t('errors.fileNotFound'))
        if (this.state.dirty || this.pending > 0 || edits !== this.editVersion) {
          this.hold()
          return
        }
        if ((file.contentRevision ?? 0) > this.revision) this.adopt(file)
      })
      .catch((error: unknown) => {
        this.hold(errorMessage(error, i18n.t('errors.reloadFailed')))
      })
      .finally(() => {
        this.loadingRemote = false
        if (this.eventRevision > this.revision && !this.state.stale) this.reconcile()
      })
  }

  save(content: unknown, reloadKey = this.state.reloadKey): Promise<void> {
    if (reloadKey !== this.state.reloadKey) return Promise.resolve()
    if (this.state.invalid || content === undefined)
      return Promise.reject(new InvalidContentError())
    const editVersion = this.editVersion
    const generation = this.generation
    this.pending += 1
    const saving = this.chain
      .catch(() => undefined)
      .then(async () => {
        if (generation !== this.generation || reloadKey !== this.state.reloadKey) return
        if (this.state.stale) throw new TranslatedError(i18n.t('errors.staleBeforeSave'))
        if (this.state.invalid) throw new InvalidContentError()
        try {
          const saved = await this.options.write(content, this.revision)
          if (generation !== this.generation) return
          if (saved) {
            this.remember(saved)
            this.revision = saved.contentRevision ?? this.revision
            this.update({ file: this.withObservedMetadata(saved) })
          }
          if (editVersion === this.editVersion && !this.invalidDraft())
            this.update({ dirty: false, canOverwrite: false, error: null })
        } catch (error) {
          if (error instanceof RevisionConflictError) {
            this.eventRevision = Math.max(this.eventRevision, error.current.contentRevision ?? 0)
            this.hold(error.message)
          }
          throw error
        }
      })
      .finally(() => {
        this.pending -= 1
        this.reconcile()
      })
    this.chain = saving
    return saving
  }

  async reload(): Promise<void> {
    this.generation += 1
    this.update({ busy: true })
    try {
      await this.chain.catch(() => undefined)
      const file = await this.options.read()
      if (!file) throw new TranslatedError(i18n.t('errors.fileNotFound'))
      this.adopt(file)
    } catch (error) {
      this.hold(errorMessage(error, i18n.t('errors.reloadFailed')))
    } finally {
      this.update({ busy: false })
      this.reconcile()
    }
  }

  async overwrite(): Promise<void> {
    if (this.invalidDraft()) throw new InvalidContentError()
    this.update({ busy: true })
    try {
      const file = await this.options.read()
      if (this.invalidDraft()) throw new InvalidContentError()
      if (!file) throw new TranslatedError(i18n.t('errors.fileNotFound'))
      const mine = this.draft
      this.revision = file.contentRevision ?? this.revision
      this.generation += 1
      this.update({
        file: { ...file, inlineContent: mine, hasInlineContent: true },
        stale: false,
        error: null,
        reloadKey: this.state.reloadKey + 1,
      })
      await this.save(mine)
    } finally {
      this.update({ busy: false })
    }
  }

  async settled(): Promise<void> {
    await this.chain.catch(() => undefined)
    await this.reading
  }
}
