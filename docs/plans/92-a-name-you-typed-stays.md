# A name you typed stays; the agent's suggestion sits beside it

## Status

| Unit                                                | Result                                                           |
| --------------------------------------------------- | ---------------------------------------------------------------- |
| Event store — event, migration v26, projection      | Implemented; covered by the runtime test through a restart       |
| No-op cases for the new event                       | Implemented; `pnpm check` green                                  |
| Runtime — pin, suggestion, namer, restore paths     | Implemented; `aside.test.ts` test, shown to fail without the pin |
| IPC — rename result and open-session shapes         | Implemented; `pnpm check` green                                  |
| Renderer — header suggestion, live events, i18n/CSS | Implemented; installed, awaiting a check by eye                  |

## Where the code differs from this plan

- `apps/desktop/src/main/ipc-handlers.ts` needed no change: the rename handler
  already returns whatever `renameConversation` returns.
- `apps/desktop/src/main/forwarded-work.ts` needed no case: `factLabel` is not a
  switch, and the forwarded reader only treats task records, the create and
  rename events and the origin as facts, so a suggestion never reaches it.
- Promoted asides and newly started conversations carry no pin state; the
  `SessionInfo` fields are optional and the schemas default them.
- **The migration is v26, not v23.** The local database was already at v25 from
  other branches' builds, so a v23 was skipped and the engine failed on startup
  with `no such column: title_pinned`. Renumbered to 26; the database moved from
  25 to 26 on 2026-11-22. Plan 94 makes migrations apply by name so this cannot
  recur.

## Current / Issue

A rename from the header and a rename from the topic namer are the same call and
the same event, so the log cannot tell them apart, and the namer's next answer
overwrites a name the user typed.

```mermaid
flowchart LR
  U[Double-click header, type a name] --> R[renameConversation]
  N[nameTopic after each sent message] --> R
  R --> E["conversation.renamed {title, previousTitle}"]
  E --> T[conversations.title]
  E --> H[Header shows the latest rename]
```

`runtime.ts` recorded this as a decision ("It renames over a name you typed, by
decision rather than by oversight") and named the fix: a flag set by
`renameConversation` and read by the namer. This plan is that fix, at the user's
request.

## Proposed

- **A typed name pins the title.** `conversation.renamed` gains `pinned`. A
  non-empty name from the header appends `pinned: true`. Old events lack the
  field and read as unpinned.
- **The namer always records a suggestion** as a new event,
  `conversation.titleSuggested { title }`, and renames only when the title is
  not pinned (`pinned: false`).
- **The namer is shown its own last suggestion as "Current title"**, not the
  pinned name — otherwise "repeat that title exactly" makes it echo the user's
  name and the suggestion stops tracking the topic.
- **The header shows the pinned name, then the suggestion in muted text**, only
  when the title is pinned and the two differ. The suggestion is a button.
- **Two ways back to following the agent**, both the same call: clearing the
  field, or clicking the suggestion. `renameConversation` with an empty title
  un-pins and takes the latest stored suggestion, or the folder name when there
  is none.
- **Both survive a restart**: two columns on `conversations`, written by the
  projection, rebuilt from the log like every other projection.

### Deliberately not doing

- **No new IPC channel.** Clicking the suggestion is `conversation:rename` with an
  empty title, so `apps/extension/src/parity.ts` needs no new entry.
- **No `listConversations` change.** The history list shows the title only; the
  runtime reads pin state straight from the projection when it opens a room.
- **No backfill.** Names typed before this change are indistinguishable in the
  log, so those conversations start unpinned and pin on their next rename.
- **The field is `pinned`, not "who renamed it".** Clearing the field is also the
  user's action, and it un-pins, so "who" cannot express it.

## Code Changes

### `packages/event-store/src/events.ts`

```ts
z.object({
  type: z.literal('conversation.renamed'),
  title: z.string(),
  previousTitle: z.string(),
  pinned: z.boolean().optional(),
}),

z.object({
  type: z.literal('conversation.titleSuggested'),
  title: z.string(),
}),
```

### `packages/event-store/src/migrations.ts` — v26

```sql
ALTER TABLE conversations ADD COLUMN title_pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversations ADD COLUMN suggested_title TEXT;
```

### `packages/event-store/src/projections.ts`

```ts
case 'conversation.renamed':
  db.prepare(
    'UPDATE conversations SET title = @title, title_pinned = @pinned WHERE id = @id'
  ).run({ id: base.conversationId, title: payload.title, pinned: payload.pinned === true ? 1 : 0 })
  break

case 'conversation.titleSuggested':
  db.prepare('UPDATE conversations SET suggested_title = @title WHERE id = @id').run({
    id: base.conversationId,
    title: payload.title,
  })
  break
```

### `packages/event-store/src/store.ts`

```ts
conversationTitle(conversationId: string): ConversationTitleState
// { titlePinned: boolean; suggestedTitle: string | null }, defaults when no row
```

### No-op cases

- `packages/orchestrator/src/transcript-lines.ts` — `case 'conversation.titleSuggested': break`,
  with the reason the repo requires on a no-op.
- `apps/desktop/src/shared/transcript-events.ts` — `'conversation.titleSuggested': 'ignore'`.

### `apps/desktop/src/main/runtime.ts`

```ts
renameConversation(conversationId, title): ConversationTitle {
  const conversation = this.require(conversationId)
  const typed = title.trim()
  if (typed !== '') return this.applyTitle(conversation, typed, true)
  const { suggestedTitle } = this.titleState(conversationId)
  return this.applyTitle(conversation, suggestedTitle ?? folderName(conversation.cwd), false)
}
```

`applyTitle` appends `conversation.renamed` when the title **or** the pin
changes — retyping the agent's exact name still pins it — and calls each
provider's `renameSession` only when the title changed.

In `nameTopic`:

```ts
const state = this.titleState(conversationId)
const current = state.suggestedTitle ?? (state.titlePinned ? null : conversation.title)
// "Current title:" is sent only when current is not null and not the folder name
...
if (title !== state.suggestedTitle) append conversation.titleSuggested
if (!state.titlePinned && title !== conversation.title) this.applyTitle(conversation, title, false)
```

The paragraph saying it renames over a typed name is deleted, and
`NAMER_INSTRUCTIONS` says "the title you last gave" instead of "the title the tab
shows now".

Every open-session shape — restore, `activeSessions`, `reopenConversation`,
`startingSession` — spreads `...this.titleState(id)`.

### `apps/desktop/src/shared/ipc.ts`

- `conversation:rename` response: `{ title, titlePinned, suggestedTitle }`.
- `OpenSessionSchema` and the `conversation:reopen` response:
  `titlePinned: z.boolean().default(false)`, `suggestedTitle: z.string().nullable().default(null)`.

### Renderer

- `Session.tsx` — `SessionInfo` gains optional `titlePinned` and `suggestedTitle`.
- `App.tsx` — the rename listener folds both event types in order; `rename`
  applies all three fields main returns.
- `workspace/ConversationColumn.tsx` — the suggestion button, a sibling of the
  main button; clicking it calls `onRename(id, '')`.
- `i18n/en.json` — `conversation.useSuggestedTitle`; `titlePlaceholder` now says
  empty means the agent's name.
- `styles.css` — `.conversation-dock-tab-suggestion`: muted, shrinks before the
  name does, takes the corner the × reserves.

## Final Flow

```mermaid
flowchart TD
  N[nameTopic answers T] --> S["append conversation.titleSuggested {T}"]
  S --> P{title pinned?}
  P -- No --> RN["append conversation.renamed {T, pinned: false}"]
  P -- Yes --> K[Title kept; header shows T muted beside it]
  U[User types a name X] --> RU["append conversation.renamed {X, pinned: true}"]
  C[User clears the field or clicks the suggestion] --> RC["append conversation.renamed {suggestion or folder, pinned: false}"]
```
