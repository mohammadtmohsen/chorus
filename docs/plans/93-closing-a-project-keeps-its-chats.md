# Closing a project keeps its chats

## Status

| Unit                                                  | Result                  |
| ----------------------------------------------------- | ----------------------- |
| Main — remember on close, `project:reopen`, forget    | Implemented, not tested |
| Engine — attach reopened chats to the asking client   | Implemented, not tested |
| Renderer — keep on close, bring back on open, warning | Implemented, not tested |

## Where the code differs from this plan

- `conversation:reopen` now also returns `draft`, so a kept chat reached from
  History comes back with its draft as well as its provider session.

## Current / Issue

Closing a project ends every chat in it, exactly as the chat's own × does, and
nothing remembers them. Opening the project again shows "No conversations" from
the rail, or starts a fresh chat when the folder is added again. The old chats
are reachable only from History, which starts their agents from scratch.

```mermaid
flowchart LR
  X[Project ×] --> C[runtime.closeProject]
  C --> E[closeConversation for each chat]
  E --> F[open-projects file drops them]
  O[Open the project again] --> N[Empty column, or a fresh chat]
```

## Proposed

Closing a project is a relaunch for that one project: its work stops, and its
chats come back the way a relaunch brings them back.

- **On close**, main records the project's open chats as `OpenConversation`
  entries (agents, provider session refs, draft, watermark) plus the project's
  layout slice, under a new `closed` list in the open-projects file. Its agents,
  terminals and dev command stop as they do now.
- **On open** — a rail click on a project with no chats open, adding the folder
  again, or reopening one of its chats from History — the renderer calls the new
  `project:reopen`. Main reopens every remembered chat through `reopen`, with
  agents dormant until the first message and their provider sessions continued,
  and returns them with the layout slice.
- **It survives a relaunch**: the `closed` list is in the same file restore reads.
- **Only two things still reset a chat**: its × and **Start over**. Ending the
  last chat of a project closes the project without remembering anything.
- **The close warning stops counting drafts**, because drafts now survive. A
  running turn and an unanswered approval still warn.

### Deliberately not doing

- **No change to what a closed project stops.** Agents, terminals, the dev
  command and Traffic stop exactly as they do now.
- **A chat still starting when the project closes is not remembered.** It has no
  entry to write down yet.
- **Starting a new chat in a closed project with the global +** does not bring
  the remembered ones back on its own; they return the next time the project is
  opened from the rail or History.

## Code Changes

### `apps/desktop/src/main/open-projects.ts`

```ts
export const ClosedProject = z.object({
  projectId: z.string(),
  conversations: z.array(OpenConversation),
  layout: ProjectLayoutSlice.nullable().default(null),
})

export const OpenProjectsFile = z.object({
  version: z.literal(1),
  projects: z.array(OpenProject),
  workspace: WorkspaceSnapshot.nullable(),
  closed: z.array(ClosedProject).default([]),
})
```

Defaulted, under the same warning `WorkspaceSnapshot` carries: a required field
would make an older file fail to parse and lose every open chat.

### `apps/desktop/src/main/runtime.ts`

- `keptProjects()` — the `closed` entries, read from the file once.
- `snapshotOpenProjects()` writes them back as `closed`.
- `closeProject(projectId, cleanup, keep?)` — with `keep`, the project's open
  entries are recorded before its chats are closed, merged with any it already
  had remembered.
- `reopenProject(projectId)` — single-flight; reopens each remembered entry that
  is not already open, and returns the restored sessions and the layout.
- `reopenConversation` uses a remembered entry when there is one, so a chat
  reached from History continues its provider session.
- `forgetProject` drops the project's remembered entries.

### IPC

- `project:close` request gains `remember?: boolean` and `layout?: ProjectLayoutSlice`.
- New `project:reopen`: `{ projectId }` → `{ sessions: OpenSession[], layout: ProjectLayoutSlice | null }`.
- `apps/extension/src/parity.ts`: `reopenProject: 'engine'`.
- `apps/engine/src/server.ts`: a reopened chat is added to the asking client's
  conversation list, as `conversation:reopen` already does.

### Renderer

- `App.tsx`
  - `finishCloseProject(projectId, remember)` flushes drafts, then sends
    `remember` and `sliceOf(...)`. The project × remembers; ending the last
    chat does not.
  - `bringBackProject(projectId)` — single-flight; adds the returned sessions,
    seeds drafts, decisions and unread, and merges the layout slice with its
    arrangement reconciled against the restored ids.
  - Called from `showProject` when the project has no chats open, from
    `openAdopted` before deciding to start a fresh chat, and from
    `openFromHistory`.
  - `closeProjectNow` no longer counts drafts as a loss.
- `workspace/store.ts` — `seedPendingDecisions` takes an optional `unread`.

## Final Flow

```mermaid
flowchart TD
  X[Project ×] --> K[Record open chats + layout as closed project]
  K --> S[Stop agents, terminals, dev command]
  O[Open the project: rail, re-add folder, History] --> R[project:reopen]
  R --> Q{Remembered chats?}
  Q -- Yes --> B[Reopen each, agents dormant, sessions continued]
  B --> L[Renderer adds them and restores the layout]
  Q -- No --> E[Empty column, or a fresh chat for a re-added folder]
  CX[Chat × or Start over] --> Z[That chat ends; nothing remembered]
```
