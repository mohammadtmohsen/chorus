# Pass context from any chat to any chat

## Status

| Unit                                                                      | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 — the passage store and one atomic send                                 | Built 2026-12-12 by codex, reviewed by claude; checked — see below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 1 — contracts, API mapping and engine support                             | Built 2026-12-12 by codex, reviewed by claude; checked — see below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2 — pass with checked provenance; deliver on every send path              | Built 2026-12-12 by codex, reviewed by claude; checked — see below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 3 — the chat it came from, through both serializers                       | Built 2026-12-12 by codex, reviewed by claude; checked — see below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 4 — **Back to _origin_** and **Send to…** with a chat picker              | Built 2026-12-12 by codex, reviewed by claude; checked — see below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 5 — passage chips in the destination, and passages shown on sent messages | Built 2026-12-12 by codex, reviewed by claude; checked — see below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 6 — open the destination in its owning window; reopen any chat by id      | Built 2026-12-12 by codex, reviewed by claude; checked — see below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Amendment — same project only                                             | Asked for by the user 2026-12-12 after trying it: a passage goes only to a chat in the source chat's project. The engine refuses another project (`passPassage`, `passage.otherProject`), its search is limited to the source's project (`findConversations`), and the picker lists only that project's open chats (`PassageTargetDialog` `projectId`). Written by claude, with the reply-row layout (Explain and Send to on line 1, Back and Forward on line 2, icons, wrapping). event-store rebuilt; desktop and engine typecheck clean; 95/95 tests in 5 files; ESLint clean; live drive 21/21 including "picker lists only this project"; installed (app.asar `f2964796…`) |

Checked 2026-12-12, after the user approved building and testing:

- Typecheck of all 26 packages clean; focused tests pass (event store, orchestrator, runtime,
  engine, renderer, 212 in the last run); Prettier and ESLint clean on every touched file.
- Full suite: 5,912 of 5,917 pass, 4 skipped. The one failure, `EditorPane.test.tsx` "scrolls back
  to the full editor…", comes from uncommitted `rowWheelSpeed` work elsewhere in the checkout
  (`rowWheelDistance` in `host-resources.ts`, `row-drag.ts`, `EditorPane.tsx`), not from this plan.
- Live: `apps/desktop/e2e/passages-drive.mjs` drives the real built app on a copy of the dev
  database with real Claude turns — 20 of 20 checks pass. Computer use was not possible: the
  Mac's screen was locked.
- Review fix during the live run: a sent passage now renders its Markdown (`Entry.tsx:1038`).
- Installed 2026-12-12 (app.asar `72d3d8a6…`); not yet tried in the installed app, which needs a restart to load it.

Asked for by the user on 2026-12-12: keep **Forward to new chat**, always offer a way back to the chat
a forwarded one came from, and let any chat pass context to any other without costing
performance — within the same project, per the amendment above. Designed by claude; challenged twice by codex against the source, and every
supported finding is folded in below.

Decided in this plan, open to change before approval:

- A passage waits in the destination as a chip. Only the ordinary **Send** delivers it, and only
  the chips left ticked. There is no "send now".
- A closed chat is a valid destination: the passage is saved to it and waits. Nothing reopens and
  no agent starts; the source chat says "Saved to _A_".
- One passage is at most 20,000 characters; one message carries at most 10 passages and 40,000
  characters of them. Longer selections are refused with a message.

## Current / Issue

```mermaid
flowchart LR
  B[Chat B · research] -->|Forward to new chat| New[a NEW chat, same project]
  B -->|Send to chat / Send to note| B
  B -. no way .-> A[existing Chat A]
  C[Chat C · mobile hotfix] -. no way .-> A
  Aside[side question] -->|forwardAside · runtime.ts:3347| Parent[its parent only]
```

- `Forward` always opens a new chat in the same project (`SessionHost.tsx:37-49`).
- **Send to chat** and **Send to note** reach the current chat only (`Session.tsx:1497-1519`).
- The window never learns where a forwarded chat came from: `transcriptAssignment` reads
  `continuedFrom` and returns only `linked` (`packages/event-store/src/store.ts:832-844`).
- Pasting a passage by hand puts its words into routing: `parseMentions` scans the whole message
  (`packages/orchestrator/src/mentions.ts:30-45`), so a quoted `@codex` re-addresses it.

## Proposed

```mermaid
flowchart TD
  Select["select a passage, or a reply's menu"] --> Back["Back to A — forwarded chats"]
  Select --> To["Send to… → picker: open chats, then a paged search"]
  Back --> Pass["conversation:passPassage(passId, …)"]
  To --> Pass
  Pass --> Check{"events belong to the source, containsPassage, ≤ 20,000, not an aside?"}
  Check -->|N| Refuse[message in the source chat]
  Check -->|Y| Store[("conversation_passage · pending · INSERT OR IGNORE by passId")]
  Store --> Push["passagesChanged(A) → every window"]
  Store --> Open{A open?}
  Open -->|Y| Reveal["reveal through Electron's owner of A's project"]
  Open -->|N| Saved["'Saved to A' in the source chat"]
  Push --> Chips["A: ticked chips 'From C · mobile fix ×' (metadata only)"]
  Chips --> Send["Send(text, passageIds snapshot)"]
  Send --> Route["route on the typed text"]
  Route --> Tx[("one transaction: user.message with its passages + mark them used")]
  Tx -->|a chip was taken meanwhile| Stale["draft kept, chips refreshed, nothing sent"]
  Tx --> Deliver["passage block → every delivery path, recovery included"]
```

- **Idle cost is zero.** No polling, no index on the hot `updated_at` column (it is rewritten on
  every event, `projections.ts:362-366`), no transcript indexing.
- **On demand only:** the picker searches 20 titles at a time after a 200 ms pause; a chat reads
  its chips' metadata when it mounts and again only on a push naming it; passage text is read by
  main at send time, never shipped to every window.
- **No new transcript access.** The destination gets the passage the user chose; `read_transcript`
  scopes are unchanged, and the passage becomes part of the destination's own message.

## Code Changes

### `packages/event-store/src/migrations.ts`

```ts
{
  version: 30,
  name: 'a-chat-holds-passages-from-other-chats',
  up: `
    CREATE TABLE conversation_passage (
      id                     TEXT    PRIMARY KEY,
      conversation_id        TEXT    NOT NULL,
      source_conversation_id TEXT    NOT NULL,
      source_project_id      TEXT    NOT NULL,
      source_title           TEXT    NOT NULL,
      source_event_ids       TEXT    NOT NULL,
      verified               INTEGER NOT NULL CHECK (verified IN (0, 1)),
      text                   TEXT    NOT NULL,
      created_at             INTEGER NOT NULL,
      state                  TEXT    NOT NULL DEFAULT 'pending'
                             CHECK (state IN ('pending', 'used', 'dismissed')),
      used_event_id          TEXT
    );
    CREATE INDEX conversation_passage_pending ON conversation_passage (conversation_id, state);
  `,
},
```

The table has a `conversation_id` column, so the existing project purge already finds it
(`purge.ts:91`). Deleting the **source** project leaves A's passages as they are: they are copies,
labelled with the source title they were saved with.

### `packages/event-store/src/store.ts`

```ts
conversationById(id: string): { conversationId: string; title: string; projectId: string; kind: string | null } | null {
  const row = this.db
    .prepare('SELECT id, title, project_id AS projectId, kind FROM conversations WHERE id = @id')
    .get({ id }) as { id: string; title: string; projectId: string; kind: string | null } | undefined
  return row === undefined ? null : { conversationId: row.id, title: row.title, projectId: row.projectId, kind: row.kind }
}

addPassage(row: PassageRow): void {
  this.db
    .prepare(
      `INSERT OR IGNORE INTO conversation_passage
         (id, conversation_id, source_conversation_id, source_project_id, source_title,
          source_event_ids, verified, text, created_at)
       VALUES (@id, @conversationId, @sourceConversationId, @sourceProjectId, @sourceTitle,
               @sourceEventIds, @verified, @text, @createdAt)`
    )
    .run(passageParams(row))
}

pendingPassageHeads(conversationId: string): PassageHead[] {
  return this.db
    .prepare(
      `SELECT id AS passageId, source_title AS sourceTitle, source_project_id AS sourceProjectId,
              verified, length(text) AS length, created_at AS createdAt
         FROM conversation_passage
        WHERE conversation_id = @conversationId AND state = 'pending'
        ORDER BY created_at
        LIMIT 50`
    )
    .all({ conversationId }) as PassageHead[]
}
```

`append()` today commits and notifies listeners in one call (`store.ts:576`), which is too late to
claim passages. It is split into a private insert step and a notify step, and a new method uses
both:

```ts
appendUserMessageWithPassages(
  conversationId: string,
  text: string,
  passageIds: readonly string[]
): { readonly stored: StoredEvent; readonly passages: readonly PassageRow[] } | 'stale' {
  const commit = this.db.transaction(() => {
    const passages = passageIds.map((id) => this.pendingPassage(conversationId, id))
    if (passages.some((passage) => passage === null)) return 'stale' as const
    const taken = passages.filter((passage): passage is PassageRow => passage !== null)
    const stored = this.insertEvent({
      conversationId,
      actor: 'user',
      payload: { type: 'user.message', text, passages: taken.map(passageOnMessage) },
    })
    for (const passage of taken) this.markPassageUsed(passage.id, stored.id)
    return { stored, passages: taken }
  })
  const result = commit()
  if (result !== 'stale') this.notify(result.stored)
  return result
}
```

### `packages/event-store/src/events.ts`

`user.message` gains an optional, attributed copy of what it carried:

```ts
passages: z
  .array(
    z.object({
      sourceConversationId: z.string(),
      sourceTitle: z.string(),
      verified: z.boolean(),
      text: z.string().max(20_000),
      passedAt: z.number().int(),
    })
  )
  .max(10)
  .optional(),
```

### `apps/desktop/src/shared/ipc.ts`

```ts
export const PASSAGE_MAX_LENGTH = 20_000
export const PASSAGES_PER_MESSAGE = 10
export const PASSAGES_MESSAGE_BUDGET = 40_000

'conversation:passPassage': {
  request: z
    .object({
      passId: z.string().uuid(),
      sourceConversationId: z.string().min(1),
      sourceEventIds: z.array(z.string().min(1).max(128)).min(1).max(20),
      text: z.string().trim().min(1).max(PASSAGE_MAX_LENGTH),
      wholeReply: z.boolean(),
      conversationId: z.string().min(1),
    })
    .strict(),
  response: z.object({
    projectId: z.string(),
    title: z.string(),
    open: z.boolean(),
  }),
},
'conversation:passages': {
  request: z.object({ conversationId: z.string().min(1) }).strict(),
  response: z.object({ passages: z.array(PassageHeadShape) }),
},
'conversation:dismissPassage': {
  request: z.object({ conversationId: z.string().min(1), passageId: z.string().min(1) }).strict(),
  response: z.object({ ok: z.boolean() }),
},
'conversation:find': {
  request: z.object({ query: z.string().trim().max(200), page: z.number().int().min(0).max(50) }).strict(),
  response: z.object({ conversations: z.array(FoundConversationShape), more: z.boolean() }),
},
```

`conversation:send` gains `passageIds: z.array(z.string().min(1)).max(PASSAGES_PER_MESSAGE).optional()`
and a `stale` answer alongside `targets`. The API maps them explicitly — `passPassage`,
`readPassages` → `conversation:passages`, `dismissPassage`, `findConversations` — in
`create-chorus-api.ts`, `ChorusApi`, and the extension's parity list (`apps/extension/src/parity.ts`).
A new engine capability, `passages`, joins `CLIENT_CAPABILITIES`; the window offers the new actions
only when the engine reports it, because an older engine would drop `passageIds` silently.

### `apps/desktop/src/main/runtime.ts`

Provenance reuses the check side questions already trust (`openAside`, `runtime.ts:3014`):

```ts
passPassage(request: IpcRequest<'conversation:passPassage'>): PassResult {
  const source = this.store.conversationById(request.sourceConversationId)
  const target = this.store.conversationById(request.conversationId)
  if (source === null || target === null) throw new Error(mainT('passage.noChat'))
  if (target.kind !== null) throw new Error(mainT('passage.notAChat'))
  if (target.conversationId === source.conversationId) throw new Error(mainT('passage.sameChat'))
  const said = request.sourceEventIds.map((id) => {
    const event = this.store.eventIn(request.sourceConversationId, id)
    return event === null ? null : spokenText(event)
  })
  if (said.some((text) => text === null)) throw new Error(mainT('passage.notFromChat'))
  const joined = said.join('\n\n')
  const text = request.wholeReply ? joined : request.text
  const verified = request.wholeReply || containsPassage({ said: joined, excerpt: request.text })
  this.store.addPassage({
    id: request.passId,
    conversationId: target.conversationId,
    source: {
      conversationId: source.conversationId,
      projectId: source.projectId,
      title: source.title,
      eventIds: request.sourceEventIds,
    },
    verified,
    text,
    createdAt: Date.now(),
  })
  this.emitPassages(target.conversationId)
  return { projectId: target.projectId, title: target.title, open: this.active.has(target.conversationId) }
}
```

An unverified selection — one whose text the matcher cannot find, such as a span across replies
whose middle messages were not sent — is still saved, but labelled "passed by the user from _B_"
rather than quoted as B's words.

In `send`, the typed text is routed first; then the message and its passages commit together, and
the block reaches every path that delivers this message — normal, live Ask, Discussion and
`recoveryText` (`runtime.ts:2595`, `2706`, `2848`, `2906`). Status and Stop return before this
point, so their chips stay pending.

```ts
const committed = this.store.appendUserMessageWithPassages(conversationId, text, passageIds ?? [])
if (committed === 'stale') return { targets: [], stale: true }
const block = passagesBlock(committed.passages)
const withPassages = (body: string): string => (block === '' ? body : `${body}\n\n${block}`)
```

```ts
export function passagesBlock(passages: readonly PassageRow[]): string {
  return passages
    .map((passage) => {
      const when = new Date(passage.createdAt).toISOString().slice(0, 10)
      const quoted = passage.text
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
      const label = passage.verified
        ? `From the chat “${passage.source.title}” (${when}):`
        : `Passed by the user from the chat “${passage.source.title}” (${when}):`
      return `${label}\n${quoted}`
    })
    .join('\n\n')
}
```

### `packages/orchestrator/src/transcript-lines.ts` and `apps/desktop/src/renderer/src/transcript.ts`

Both readers use only `payload.text` today (`transcript-lines.ts:68`, `transcript.ts:838`). Each
adds the message's `passages`, so A's agents can find them again with `read_transcript` after a
restart, and the sent message shows them under the typed line.

### `apps/desktop/src/main/ipc-handlers.ts` and `apps/desktop/src/renderer/src/transcript.ts`

`transcriptAssignment` returns `parent: { conversationId, title }` from the query it already runs,
and both assignment serializers (`ipc-handlers.ts:1082`, `transcript.ts:633`) carry it. **Back to
_origin_** shows whenever `parent` is set, before any task is marked.

### `apps/desktop/src/renderer/src/Session.tsx`

The selection keeps every message id it spans, in order, rather than its two endpoints
(`Session.tsx:995`). The pill and each agent reply's menu gain two actions beside **Forward to new
chat**; the passage is captured before the picker takes focus:

```tsx
{
  origin !== null && (
    <button
      type="button"
      className="quote-offer-action"
      onClick={() => passTo(origin.conversationId)}
    >
      {origin.title === null
        ? t('conversation.backToOrigin')
        : t('conversation.backTo', { title: origin.title })}
    </button>
  )
}
;<button
  type="button"
  className="quote-offer-action"
  aria-haspopup="dialog"
  onClick={choosePassageTarget}
>
  {t('conversation.sendTo')}
</button>
```

```ts
const passTo = useCallback(
  (target: string, passage: PassageSelection | null = selected) => {
    if (passage === null) return
    setSelected(null)
    window.getSelection()?.removeAllRanges()
    const passId = crypto.randomUUID()
    window.chorus
      .passPassage({
        passId,
        sourceConversationId: conversationId,
        sourceEventIds: passage.sourceEventIds,
        text: passage.text,
        wholeReply: passage.wholeReply,
        conversationId: target,
      })
      .then((passed) =>
        passed.open
          ? window.chorus.revealConversation({
              projectId: passed.projectId,
              conversationId: target,
            })
          : setNotice(t('conversation.savedTo', { title: passed.title }))
      )
      .catch(fail(setError))
  },
  [conversationId, selected, t]
)
```

Above the composer, the destination lists its pending passages as ticked chips. The ticked set is
snapshotted when Send is pressed, a passage arriving afterwards stays pending, and the counter
refuses more than 10 or 40,000 characters:

```tsx
{
  passages.length > 0 && (
    <ul className="composer-passages" aria-label={t('conversation.passages')}>
      {passages.map((passage) => (
        <li key={passage.passageId} className="composer-passage" data-verified={passage.verified}>
          <label>
            <input
              type="checkbox"
              checked={included.has(passage.passageId)}
              onChange={() => {
                toggleIncluded(passage.passageId)
              }}
            />
            {t('conversation.passageFrom', { title: passage.sourceTitle })}
          </label>
          <button
            type="button"
            aria-label={t('conversation.dismissPassage', { title: passage.sourceTitle })}
            onClick={() => {
              void window.chorus
                .dismissPassage({ conversationId, passageId: passage.passageId })
                .catch(fail(setError))
            }}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  )
}
```

A `stale` answer keeps the draft, refreshes the chips and says which passage was already used or
removed.

### NEW: `apps/desktop/src/renderer/src/PassageTargetDialog.tsx`

One component on `useDialog(onClose)` (`useDialog.ts:56`), which already gives focus handling and
Escape. Open chats of this window come first, grouped by project; typing searches
`conversation:find` after 200 ms, 20 at a time with **More**. Arrow keys move the choice, Enter
picks, Escape returns to the source chat. The current chat and asides are never listed.

### `apps/desktop/src/main/index.ts` and `apps/desktop/src/main/runtime.ts`

The reveal goes through Electron's existing owner lookup — `detachedWindowOf(projectId)`, else the
main window (`index.ts:837-842`) — and the existing `REVEAL_PUSH_CHANNEL` (`ipc.ts:2499`), never
`PeerRegistry.choose`, which prefers the caller (`apps/engine/src/peers.ts:205`). It rechecks that
the destination is still open before focusing.

Reopen looks a chat up by id with `conversationById` instead of searching the latest 200
(`runtime.ts:4938`), so any chat the picker finds can also be opened.

### `apps/desktop/src/renderer/src/i18n/en.json` and `apps/desktop/src/main/i18n` messages

```json
"backTo": "Back to {{title}}",
"backToOrigin": "Back to the chat this came from",
"sendTo": "Send to…",
"savedTo": "Saved to {{title}} — it will be there when you open that chat.",
"passages": "Passed from other chats",
"passageFrom": "From {{title}}",
"dismissPassage": "Remove the passage from {{title}}",
"passagesStale": "A passage was already used or removed. Check the passages and send again."
```

Main adds `passage.noChat`, `passage.notAChat`, `passage.sameChat` and `passage.notFromChat` to the
strings `mainT` reads (`main/i18n.ts:12`).

## Final Flow

```mermaid
sequenceDiagram
  actor User
  participant C as Chat C (mobile fix)
  participant Main as engine runtime
  participant DB as event store
  participant Owner as A's owning window
  participant Agents as A's agents

  User->>C: select the fix summary → Back to A
  C->>Main: passPassage(passId, C's event ids, text)
  Main->>DB: eventIn + containsPassage → INSERT OR IGNORE pending
  Main-->>Owner: passagesChanged(A); reveal if A is open
  Owner-->>User: ticked chip "From C · mobile fix ×"
  User->>Owner: "Both are in — continue the release" + Send
  Owner->>Main: send(text, [C's passage, B's passage])
  Main->>Main: route on the typed text only
  Main->>DB: one transaction — user.message with passages, both marked used
  Main->>Agents: typed text + "From the chat …" quotes, on every delivery path
```

Acceptance cases the implementation must pass:

- Two windows press Send on the same chip while another passage arrives: one message owns the chip,
  the other gets `stale` with its draft intact, and the new passage stays pending.
- B and C pass into A while A is detached and has an unsent draft: both chips appear once, the
  draft is untouched, and one Send carries both.
- A closed A receives a passage: nothing reopens, C says "Saved to A", and the chip is there when A
  is opened from the picker — even when A is older than the latest 200 chats.
- A passage containing `@codex` does not change who receives A's message.
- After a restart, A's agents can read the passages through `read_transcript`.
