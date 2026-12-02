import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { DriveFileFull } from '@chorus/drive-protocol'
import { getFile, on } from '@/storage'
import { ContentSession } from './contentSession'
import { registerNavigationBlocker } from '@/routing/navigation'
import { toast } from '@/utils/toast/toast'

export type EditorSave = (
  content: unknown,
  opts?: { ifMatchContentRevision?: number }
) => Promise<DriveFileFull | undefined>

export interface EditorProps {
  file: DriveFileFull
  onSave: EditorSave
  onDirty?: ((content: unknown) => void) | undefined
  embedded?: boolean | undefined
}

export interface EditorContentProps {
  file: DriveFileFull
  onSave: (content: unknown) => Promise<void>
  onDirty: (content: unknown) => void
  embedded?: boolean | undefined
}

export const useConflictHold = ({ file, onSave, embedded, onDirty }: EditorProps) => {
  const { t: translate } = useTranslation()
  const writeRef = useRef(onSave)
  const dirtyRef = useRef(onDirty)
  writeRef.current = onSave
  dirtyRef.current = onDirty
  const session = useMemo(
    () =>
      new ContentSession(file, {
        read: () => getFile(file.id),
        write: (content, revision) =>
          writeRef.current(content, embedded ? {} : { ifMatchContentRevision: revision }),
        embedded,
      }),
    [file.id, embedded]
  )
  const state = useSyncExternalStore(session.subscribe, session.snapshot)

  useEffect(() => {
    let active = true
    const stop = on('drive.file.updated', (updated) => {
      session.receive(updated)
    })
    if (!embedded) {
      void getFile(file.id)
        .then((latest) => {
          if (active && latest) session.observe(latest)
        })
        .catch(() => undefined)
    }
    return () => {
      active = false
      stop()
    }
  }, [session, embedded, file.id])
  useEffect(() => {
    session.observe(file)
  }, [session, file])
  useEffect(
    () => () => {
      if (!embedded) void session.flush().catch(() => undefined)
    },
    [session, embedded]
  )
  useEffect(() => {
    if (embedded) return undefined
    return registerNavigationBlocker(() => {
      if (!session.snapshot().invalid) return true
      toast.error(translate('errors.invalidJsonDraft'))
      return false
    })
  }, [session, embedded, translate])
  const reloadKey = state.reloadKey
  const save = useCallback(
    (content: unknown) => session.save(content, reloadKey),
    [session, reloadKey]
  )
  const markDirty = useCallback(
    (content: unknown) => {
      if (session.snapshot().reloadKey !== reloadKey) return
      session.markDirty(content, reloadKey)
      dirtyRef.current?.(content)
    },
    [session, reloadKey]
  )

  return {
    ...state,
    save,
    markDirty,
    reload: () => session.reload(),
    overwrite: () => session.overwrite(),
  }
}
