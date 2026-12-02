import { describe, expect, it, vi } from 'vitest'
import type { DriveFileFull } from '@chorus/drive-protocol'
import { ContentSession, InvalidContentError } from './contentSession'
import { RevisionConflictError } from '@/storage/service'

const file = (revision: number, content: unknown = 'theirs'): DriveFileFull => ({
  id: 'a'.repeat(24),
  folderId: null,
  name: 'note.md',
  surface: 'md',
  mimeType: 'text/markdown',
  sizeBytes: 1,
  createdAt: '',
  updatedAt: '',
  contentRevision: revision,
  inlineContent: content,
})
const event = (revision: number, contentChanged = true) => ({
  ...file(revision),
  contentChanged,
})

const deferred = <T>() => {
  let resolve: (value: T) => void = () => {
    throw new Error('not initialized')
  }
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('ContentSession', () => {
  it('adopts its own save event even when the event precedes the response', async () => {
    const response = deferred<DriveFileFull>()
    const revisions: number[] = []
    const session = new ContentSession(file(1), {
      read: () => Promise.resolve(file(2)),
      write: (_content, revision) => {
        revisions.push(revision)
        return response.promise
      },
    })
    session.markDirty('mine')
    const saving = session.save('mine')
    await Promise.resolve(undefined)
    session.receive(event(2))
    response.resolve(file(2, 'mine'))
    await saving
    expect(revisions).toEqual([1])
    expect(session.snapshot().stale).toBe(false)
    expect(session.snapshot().dirty).toBe(false)
  })

  it('keeps genuinely newer events received during a save', async () => {
    const response = deferred<DriveFileFull>()
    const session = new ContentSession(file(1), {
      read: () => Promise.resolve(file(3)),
      write: () => response.promise,
    })
    session.markDirty('mine')
    const saving = session.save('mine')
    await Promise.resolve(undefined)
    session.receive(event(2))
    session.receive(event(3))
    session.markDirty('newer mine')
    response.resolve(file(2, 'mine'))
    await saving
    expect(session.snapshot().stale).toBe(true)
    expect(session.snapshot().dirty).toBe(true)
  })

  it('reloads a clean editor in place and ignores rename events', async () => {
    const session = new ContentSession(file(1), {
      read: () => Promise.resolve(file(2)),
      write: () => Promise.resolve(file(3)),
    })
    session.receive(event(2, false))
    expect(session.snapshot().reloadKey).toBe(0)
    session.receive(event(2))
    await session.settled()
    expect(session.snapshot().file.contentRevision).toBe(2)
    expect(session.snapshot().reloadKey).toBe(1)
  })

  it('holds dirty content before its autosave debounce has fired', () => {
    const session = new ContentSession(file(1), {
      read: () => Promise.resolve(file(2)),
      write: () => Promise.resolve(file(3)),
    })
    session.markDirty('draft')
    session.receive(event(2))
    expect(session.snapshot().stale).toBe(true)
    expect(session.snapshot().file.contentRevision).toBe(1)
  })

  it('overwrites with the freshest revision and preserves a second CAS conflict', async () => {
    const revisions: number[] = []
    const session = new ContentSession(file(1), {
      read: () => Promise.resolve(file(3)),
      write: (_content, revision) => {
        revisions.push(revision)
        return Promise.reject(new RevisionConflictError(file(4)))
      },
    })
    session.markDirty('mine')
    session.receive(event(2))
    await expect(session.overwrite()).rejects.toBeInstanceOf(RevisionConflictError)
    expect(revisions).toEqual([3])
    expect(session.snapshot().stale).toBe(true)
    expect(session.snapshot().dirty).toBe(true)
  })

  it('invalidates old callbacks on reload so discarded drafts cannot flush', async () => {
    const writes: unknown[] = []
    const session = new ContentSession(file(1), {
      read: () => Promise.resolve(file(2)),
      write: (content) => {
        writes.push(content)
        return Promise.resolve(file(3))
      },
    })
    const oldGeneration = session.snapshot().reloadKey
    session.markDirty('discarded')
    session.receive(event(2))
    await session.reload()
    await session.save('discarded', oldGeneration)
    expect(writes).toEqual([])
    expect(session.snapshot().file.inlineContent).toBe('theirs')
  })
  it('observes newer cached content and rename metadata without discarding a draft', () => {
    const session = new ContentSession(file(1), {
      read: () => Promise.resolve(file(3)),
      write: () => Promise.resolve(file(4)),
    })
    session.observe(file(2, 'fresh'))
    expect(session.snapshot().file.inlineContent).toBe('fresh')
    session.markDirty('mine')
    session.observe({ ...file(2, 'fresh'), name: 'renamed.md', revision: 3 })
    expect(session.snapshot().file.name).toBe('renamed.md')
    expect(session.snapshot().stale).toBe(false)
    session.observe(file(3))
    expect(session.snapshot().stale).toBe(true)
    expect(session.snapshot().dirty).toBe(true)
  })

  it('flushes a valid dirty draft on navigation and never flushes a held draft', async () => {
    const writes: unknown[] = []
    const session = new ContentSession(file(1), {
      read: () => Promise.resolve(file(2)),
      write: (content) => {
        writes.push(content)
        return Promise.resolve(file(2))
      },
    })
    session.markDirty('navigation draft')
    await session.flush()
    expect(writes).toEqual(['navigation draft'])
    session.markDirty('held draft')
    session.receive(event(3))
    await session.flush()
    expect(writes).toEqual(['navigation draft'])
  })

  it('does not conflict when a notebook save advances an embedded tab revision', () => {
    const session = new ContentSession(file(1), {
      embedded: true,
      read: () => Promise.resolve(file(2)),
      write: () => Promise.resolve(undefined),
    })
    session.markDirty('tab draft')
    session.observe(file(2, 'tab draft'))
    expect(session.snapshot().stale).toBe(false)
    expect(session.snapshot().dirty).toBe(true)
  })

  it('refuses an old valid snapshot while the current draft is invalid', async () => {
    const writes: unknown[] = []
    const session = new ContentSession(file(1), {
      read: () => Promise.resolve(file(2)),
      write: (content) => {
        writes.push(content)
        return Promise.resolve(file(2))
      },
    })
    session.markDirty('old valid')
    session.markDirty(undefined)
    await expect(session.save('old valid')).rejects.toBeInstanceOf(InvalidContentError)
    await session.flush()
    expect(writes).toEqual([])
    expect(session.snapshot().dirty).toBe(true)
    expect(session.snapshot().invalid).toBe(true)
  })

  it('does not mark an invalid draft clean when an earlier save returns', async () => {
    const response = deferred<DriveFileFull>()
    const session = new ContentSession(file(1), {
      read: () => Promise.resolve(file(2)),
      write: () => response.promise,
    })
    session.markDirty('valid')
    const saving = session.save('valid')
    await Promise.resolve(undefined)
    await Promise.resolve(undefined)
    session.markDirty(undefined)
    response.resolve(file(2, 'valid'))
    await saving
    expect(session.snapshot().dirty).toBe(true)
    expect(session.snapshot().invalid).toBe(true)
  })

  it('retains a rename observed after the store write but before the save response', async () => {
    const response = deferred<DriveFileFull>()
    const session = new ContentSession(
      { ...file(1), revision: 1 },
      {
        read: () => Promise.resolve(file(2)),
        write: () => response.promise,
      }
    )
    session.markDirty('mine')
    const saving = session.save('mine')
    session.observe({ ...file(2, 'mine'), name: 'renamed.md', revision: 3 })
    response.resolve({ ...file(2, 'mine'), revision: 2 })
    await saving
    expect(session.snapshot().file.name).toBe('renamed.md')
    expect(session.snapshot().file.revision).toBe(3)
    expect(session.snapshot().file.inlineContent).toBe('mine')
    expect(session.snapshot().stale).toBe(false)
    expect(session.snapshot().dirty).toBe(false)
  })

  it('keeps an invalid draft and its reload key when overwrite becomes invalid during its read', async () => {
    const response = deferred<DriveFileFull>()
    const writes: unknown[] = []
    const session = new ContentSession(file(1), {
      read: () => response.promise,
      write: (content) => {
        writes.push(content)
        return Promise.resolve(file(3))
      },
    })
    session.markDirty('mine')
    session.receive(event(2))
    const reloadKey = session.snapshot().reloadKey
    const overwriting = session.overwrite()
    session.markDirty(undefined)
    response.resolve(file(2))
    await expect(overwriting).rejects.toBeInstanceOf(InvalidContentError)
    expect(writes).toEqual([])
    expect(session.snapshot().reloadKey).toBe(reloadKey)
    expect(session.snapshot().file.contentRevision).toBe(1)
    expect(session.snapshot().dirty).toBe(true)
    expect(session.snapshot().invalid).toBe(true)
    expect(session.snapshot().stale).toBe(true)
  })
})

const surfaces = [
  ['md', 'note.md', '# External write'],
  ['json', 'data.json', { by: 'external' }],
  ['word', 'document.docx', { json: { type: 'doc', content: [] }, html: '<p>External</p>' }],
  ['excel', 'sheet.xlsx', { sheetOrder: [], sheets: {} }],
  [
    'diagram',
    'diagram.excalidraw',
    { type: 'excalidraw', version: 2, elements: [], appState: {}, files: {} },
  ],
  [
    'notebook',
    'notebook',
    { v: 1, tabs: [{ id: 'tab', title: 'External', type: 'md', content: '# External' }] },
  ],
] as const

describe('shared editor update contract', () => {
  it.each(surfaces)(
    'publishes a clean %s reload with the exact incoming content',
    async (surface, name, content) => {
      const initial = { ...file(1, 'initial'), name, surface }
      const incoming = { ...initial, contentRevision: 2, inlineContent: content }
      const write = vi.fn(() => Promise.resolve(incoming))
      const session = new ContentSession(initial, { read: () => Promise.resolve(incoming), write })
      const rendered: unknown[] = []
      const stop = session.subscribe(() => {
        rendered.push(session.snapshot().file.inlineContent)
      })
      session.receive({ ...incoming, contentChanged: true })
      await session.settled()
      expect(rendered).toEqual([content])
      expect(session.snapshot()).toMatchObject({
        file: incoming,
        reloadKey: 1,
        dirty: false,
        stale: false,
      })
      expect(write).not.toHaveBeenCalled()
      stop()
    }
  )

  it.each(surfaces)(
    'keeps a dirty %s draft in a conflict hold on an external update',
    async (surface, name, content) => {
      const initial = { ...file(1, 'initial'), name, surface }
      const incoming = { ...initial, contentRevision: 2, inlineContent: content }
      const read = vi.fn(() => Promise.resolve(incoming))
      const write = vi.fn(() => Promise.resolve(incoming))
      const session = new ContentSession(initial, { read, write })
      session.markDirty(content)
      session.receive({ ...incoming, contentChanged: true })
      await session.flush()
      expect(session.snapshot()).toMatchObject({
        file: initial,
        reloadKey: 0,
        dirty: true,
        stale: true,
      })
      expect(read).not.toHaveBeenCalled()
      expect(write).not.toHaveBeenCalled()
    }
  )
})
