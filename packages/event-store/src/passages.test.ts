import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { purgeProject } from './purge.js'
import { openSqlite, type SqliteHandle } from './sqlite.js'
import { EventStore } from './store.js'

let db: SqliteHandle
let store: EventStore

function pass(id: string, text = id, conversationId = 'A'): boolean {
  return store.addPassage({
    id,
    conversationId,
    sourceConversationId: 'B',
    sourceProjectId: 'research',
    sourceTitle: 'Research',
    sourceEventIds: ['reply'],
    verified: true,
    text,
    createdAt: 1,
  })
}

beforeEach(() => {
  db = openSqlite({ path: ':memory:' })
  store = EventStore.open(db).store
  for (const [id, projectId] of [
    ['A', 'release'],
    ['B', 'research'],
  ] as const) {
    store.append({
      conversationId: id,
      actor: 'user',
      payload: { type: 'conversation.created', projectId, title: id },
    })
  }
})

afterEach(() => {
  store.close()
})

describe('passed passages', () => {
  it('adds a pass once and returns only metadata, including the exact character budget', () => {
    expect(pass('one', 'a🚀')).toBe(true)
    expect(pass('one', 'a🚀')).toBe(false)
    expect(store.pendingPassageHeads('A')).toEqual([
      {
        passageId: 'one',
        sourceProjectId: 'research',
        sourceTitle: 'Research',
        verified: true,
        length: 3,
        createdAt: 1,
      },
    ])
    expect(store.pendingPassage('B', 'one')).toBeNull()
  })

  it('rolls back a stale send and publishes after the passage claim commits', () => {
    pass('one')
    pass('two')
    expect(store.dismissPassage('A', 'two')).toBe(true)
    expect(store.appendUserMessageWithPassages('A', 'Release', ['one', 'two'])).toBe('stale')
    expect(store.pendingPassage('A', 'one')?.text).toBe('one')
    expect(store.count('A', { types: ['user.message'] })).toBe(0)
    let pendingAtNotification: number | undefined
    store.subscribe(() => {
      pendingAtNotification = store.pendingPassageHeads('A').length
    })
    const sent = store.appendUserMessageWithPassages('A', 'Release', ['one'])
    expect(sent).toMatchObject({
      payload: {
        text: 'Release',
        passages: [
          {
            sourceConversationId: 'B',
            sourceTitle: 'Research',
            verified: true,
            text: 'one',
            passedAt: 1,
          },
        ],
      },
    })
    expect(pendingAtNotification).toBe(0)
    expect(store.appendUserMessageWithPassages('A', 'Release again', ['one'])).toBe('stale')
    expect(store.dismissPassage('A', 'one')).toBe(false)
  })

  it('lets only one of two sends own a chip and keeps another arriving between them', async () => {
    pass('first')
    const snapshot = store.pendingPassageHeads('A').map((head) => head.passageId)
    const send = () => store.appendUserMessageWithPassages('A', 'Continue', snapshot)
    const [first, , second] = await Promise.all([
      Promise.resolve().then(send),
      Promise.resolve().then(() => pass('later')),
      Promise.resolve().then(send),
    ])
    expect(first).toMatchObject({ type: 'user.message' })
    expect(second).toBe('stale')
    expect(store.count('A', { types: ['user.message'] })).toBe(1)
    expect(store.pendingPassageHeads('A').map((head) => head.passageId)).toEqual(['later'])
  })

  it('rejects duplicates and oversized messages without consuming any passage', () => {
    for (const id of ['one', 'two', 'three']) pass(id, 'x'.repeat(20_000))
    expect(() =>
      store.appendUserMessageWithPassages('A', 'large', ['one', 'two', 'three'])
    ).toThrow()
    expect(store.appendUserMessageWithPassages('A', 'duplicate', ['one', 'one'])).toBe('stale')
    expect(store.pendingPassageHeads('A')).toHaveLength(3)
    expect(store.count('A', { types: ['user.message'] })).toBe(0)
  })

  it('keeps the destination copy on source purge and removes it on destination purge', () => {
    pass('one')
    purgeProject(db, 'research')
    expect(store.pendingPassage('A', 'one')?.sourceTitle).toBe('Research')
    purgeProject(db, 'release')
    expect(store.pendingPassageHeads('A')).toEqual([])
  })

  it('pages title matches in stable order and treats wildcard characters literally', () => {
    for (let i = 0; i < 21; i++) {
      store.append(
        {
          conversationId: `chat-${String(i).padStart(2, '0')}`,
          actor: 'user',
          payload: { type: 'conversation.created', projectId: 'release', title: '100%_ Ready' },
        },
        15
      )
    }
    const first = store.findConversations('%_', 0)
    const second = store.findConversations('%_', 1)
    expect(first.more).toBe(true)
    expect(first.conversations).toHaveLength(20)
    expect(second.more).toBe(false)
    expect(second.conversations).toHaveLength(1)
    const ids = [...first.conversations, ...second.conversations].map((row) => row.conversationId)
    expect(new Set(ids).size).toBe(21)
    expect(store.findConversations('%x', 0).conversations).toEqual([])
  })
})
