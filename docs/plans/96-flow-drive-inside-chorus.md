# FlowDrive inside Chorus

## Status

| Unit                                    | Owner  | Result                                                                 |
| --------------------------------------- | ------ | ---------------------------------------------------------------------- |
| Plan + two source-backed challenges     | Claude | Done. Challenges run by Claude subagents while Codex was down          |
| U0 `packages/drive-protocol` + skeleton | Claude | Done                                                                   |
| U1 `packages/drive-store`               | Codex  | Accepted                                                               |
| U2 `apps/drive` — the move              | Codex  | Accepted after the `*Parts` split was undone                           |
| U3 host — engine, main, shell           | Codex  | Accepted after four review fixes (engine survives a broken `drive.db`) |
| U4 agent tools                          | Codex  | Accepted after `read_file` gained lossless revision-pinned paging      |
| U5 translations                         | Codex  | Accepted. 460 keys; a missing key fails the catalogue test             |
| U6 e2e driver + verification            | Claude | Done. `apps/desktop/e2e/drive-drive.mjs` holds on the final code       |

### Verification on the final code (2026-12-01)

| Check                                            | Result                                                                                 |
| ------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `pnpm check`                                     | Exit 0: typecheck 26/26, ESLint, Prettier, `workbench:check`, 5,577 tests passed       |
| `DRIVE_E2E_ONLY=ui node e2e/drive-drive.mjs`     | ALL HELD: AC1–AC6, AC10, restart persistence                                           |
| `DRIVE_E2E_ONLY=agents node e2e/drive-drive.mjs` | ALL HELD: real Claude and Codex writes, open editor follows, version kept and restored |

| Criterion                                                          | Result                                            |
| ------------------------------------------------------------------ | ------------------------------------------------- |
| AC1 rail opens and closes Drive                                    | PASS, live                                        |
| AC2 every editable kind opens, edits autosave, survive a restart   | PASS, live                                        |
| AC3 uploads stored, served sandboxed with ranges, rendered         | PASS, live                                        |
| AC4 rename, move, trash, restore, purge, unique names, cycles      | PASS, live                                        |
| AC5 search, recent, stats                                          | PASS, live                                        |
| AC6 nothing leaves the machine; diagram fonts load from the bundle | PASS, live                                        |
| AC7 Claude and Codex write; an open editor follows                 | PASS, live                                        |
| AC8 agent writes keep versions; restore works                      | PASS, live                                        |
| AC9 Discussion sessions refuse writes                              | PASS in unit tests; not driven live               |
| AC10 page fenced in; file content sandboxed; shell has no bridge   | PASS, live                                        |
| AC11 strings translated                                            | PASS in the catalogue test; not audited on screen |
| AC12 gate                                                          | PASS                                              |
| AC13 existing behaviour unchanged                                  | PASS, full suite                                  |

Work happens in the worktree `~/code/chorus-drive` on branch `feat/drive`. Nothing
is committed or pushed until the user asks. `~/code/chorus` holds another
session's uncommitted work (plan 95) and is not touched.

## Where the code differs from this plan

- `adoptConvertedContent` takes `ifMatchContentRevision` too, so a conversion
  started before a newer edit is refused, and a restored original can still be
  converted again.
- Schema version 2: a deleted notebook asset is only marked, and its bytes stay
  while current content or a kept version still references it.
- Trashed folders are hidden from live listings and refused as destinations.
  Trash timestamps are unique, so two trash operations in one millisecond still
  restore separately.
- `read_file` pages the exact serialized content (40,000 characters, 24,000
  bytes per response) pinned to `contentRevision`, because a 16 KB abbreviated
  read could not be edited losslessly.
- Chromium logs a CSP violation for every remote `src` of a `FontFace` even when
  the local first source loads, so Excalidraw's `esm.sh` fallbacks show as blocked
  requests. None is sent; the e2e counts only requests that actually left.
- Moved FlowDrive files keep FlowDrive's own layout. Splitting them into
  `*Parts` folders was a bulk restructure the user's rules forbid, so it was
  undone. New logic got its own modules, each with tests.

## Decisions taken with the user

| Question                     | Answer                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------- |
| Where FlowDrive lives        | Chorus is its only home. There is no server, domain or other user               |
| How the code arrives         | Copied fresh into `apps/drive`. No git history. `~/code/flow-drive` untouched   |
| Existing data                | The drive starts empty. Nothing is imported from Chrome                         |
| How many drives              | One for all of Chorus. It belongs to no project                                 |
| Agent writes                 | Auto-allowed                                                                    |
| Undoing an agent's overwrite | The previous content is kept on every agent write, with a restore action        |
| Discussion sessions          | Refuse drive writes, as they refuse file writes                                 |
| Where the UI runs            | Desktop only in the first version. The tools also work in the VS Code extension |
| How it opens                 | A rail button opens a full-window Drive view                                    |
| Translations                 | Their own phase, right after the move and before release                        |

## Current / Issue

FlowDrive is a separate Next.js app. Its files live in one browser's IndexedDB and
OPFS (`flow-drive/CLAUDE.md:5`). Its document, diagram and sheet editors always run
through Yjs with `y-indexeddb`, even with no server (`DocumentEditor.tsx:2653`,
`DiagramEditorScreen.tsx:28-31`, `SheetEditorScreen.tsx:70-73`). No editor sends a
revision when it saves, so saves are last-writer-wins; conflict warnings came only
from the sync and collab layers (`src/sync/client.ts:183`, collab awareness). Its MCP
reaches a server that no longer exists. Chorus has no drive, and its agents cannot
reach one.

```mermaid
flowchart LR
  subgraph FD[flow-drive, standalone]
    UI[Next.js app] --> Y[Yjs + y-indexeddb]
    UI --> IDB[(IndexedDB + OPFS)]
    UI -. auth on .-> SRV[server, sync, collab]
    MCP[mcp/server.mjs] --> SRV
  end
  AG[Chorus agents] -.-x IDB
```

## Proposed

```mermaid
flowchart LR
  RAIL[QuickRail Drive button] --> STAGE[DriveStage measures the pane region]
  STAGE -- drive:geometry / drive:visible --> MAIN
  VIEW[Drive WebContentsView<br/>persist:chorus-drive<br/>chorus-drive://app/] -- chorusDrive.call / stage --> MAIN[desktop main<br/>sender-gated ipcMain]
  MAIN -- drive:call --> ENG[engine: DriveIpc]
  ENG --> STORE[(packages/drive-store<br/>drive/drive.db<br/>drive/blobs/ab/cd/sha256)]
  AG[Claude / Codex / DeepSeek] -- chorus_drive tools --> RT[ChorusRuntime.drive] --> STORE
  STORE -- onEvent --> ENG -- push drive:changed --> MAIN --> VIEW
  VIEW -- files/<id>/content --> MAIN -- drive:resolve --> ENG
```

### Shape

- **`packages/drive-protocol`** (done) — FlowDrive's types without `access`, plus
  `contentRevision`; the `DriveMethods` contract with a `DriveResult` envelope and
  error codes; `DriveEvent` with `contentChanged`; the channel and scheme
  constants; and the pure helpers `mimes`, `kinds`, `notebook` and `csv`.
- **`packages/drive-store`** — the rules now in `src/storage/service.ts`, ported to
  synchronous better-sqlite3 over `<userData>/drive/drive.db`, with blobs in
  `drive/blobs/ab/cd/<sha256>`, uploads arriving through `drive/staging/<uuid>`.
  Opened and closed by the engine alone.
- **`apps/drive`** — FlowDrive's UI as a Vite + React 19.2 app. Next.js, Yjs, sync,
  collaboration, sign-in, members, access levels and the profile are removed.
  `src/storage/service.ts` keeps its export names and becomes a client over
  `window.chorusDrive`.
- **Host** — one `drive:call` engine contract registered beside `GitIpc`; a
  sender-gated `ipcMain` relay; a `drive:changed` push forwarded to the Drive view
  once; a `chorus-drive` scheme served on the Drive partition's own session.
- **Agents** — a `chorus_drive` toolset on the `chorus_note` pattern for the
  Claude adapter (DeepSeek inherits it) and the Codex adapter. The VS Code
  extension runs the same engine, so it gets the tools with no change.

### Conflicts — the design every editor follows

- `contentRevision` moves only when content changes. A rename, move or trash
  never conflicts with a save.
- An editor records the `contentRevision` of the content it loaded, sends it as
  `ifMatchContentRevision` on every save, and adopts the revision each save returns.
- A stale save fails with `stale-revision` and the current file. The editor enters
  the existing conflict hold (`useConflictHold`): reload theirs, or overwrite with mine.
- A `drive.file.updated` event with `contentChanged` and a newer revision reloads a
  clean editor in place and puts a dirty one into the conflict hold.
- The file cache refetches on `contentChanged`. It never patches new metadata over
  old content (`useDrive.ts:95-98`).
- All six editors follow this, including Document and Diagram, which have no hold today.

### Bytes

- **Up:** the page calls `chorusDrive.stage(bytes)`. Main writes
  `<userData>/drive/staging/<uuid>` and returns `{ stagingId, sizeBytes }`. Only that
  crosses the engine socket, whose frames cap at 64 MiB (`apps/engine/src/protocol.ts:7`).
  The store hashes the staged file and moves it into `blobs/`.
- **Down:** URLs, not calls. `chorus-drive://app/files/<id>/content` and
  `chorus-drive://app/notebook-assets/<nb>/<asset>`. Main resolves the path with the
  engine's `drive:resolve`, which the page cannot call, and streams the file with
  `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff` and its
  real type. Same origin as the app, so pdf.js needs no CORS.
- **Convert** stays page-side: fetch the URL, convert with mammoth or exceljs, then
  `adoptConvertedContent`.

### Security

- The Drive view is sandboxed, context-isolated and has no node integration. It may
  only be at `chorus-drive://app/…`. Every other navigation, popup and webview
  attach is refused. External `http(s)` links open in the system browser.
- Page permissions match the browser's: `fullscreen` and `clipboard-sanitized-write`.
- The app's responses carry a CSP of `default-src 'none'`; `script-src 'self'
'wasm-unsafe-eval'`; `style-src 'self' 'unsafe-inline'`; `img-src 'self' data:
blob:`; `font-src 'self' data:`; `worker-src 'self' blob:`; `connect-src 'self'
data: blob:`; `media-src 'self' data: blob:`; `object-src 'none'`; `base-uri
'none'`; `form-action 'none'`; `frame-ancestors 'none'`. Remote images in
  agent-written content therefore do not load.
- `drive:call` and `drive:stage` answer only the Drive view's own main frame.
  `drive:resolve` is never exposed to any page.
- Unknown `drive:call` methods and malformed arguments fail with `invalid`.

### Deliberately not doing

- Sync, sign-in, sharing, members, live collaboration, per-file `access`.
- Importing the Chrome drive. Any change to `~/code/flow-drive`.
- A Drive UI in the VS Code extension.
- Backup tooling. The drive is ordinary files that can be copied while Chorus is closed.
- An agent tool that restores a version. Restoring is a person's action.
- Permanent delete as an agent tool. Emptying the trash stays a person's action.

## Acceptance criteria

| #    | Criterion                                                                                                                                                                                                                               |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC1  | Desktop: a rail button opens a Drive view over the pane region; pressing it again closes it. Drive and a showing web tab never cover each other. The extension shows no button                                                          |
| AC2  | The drive starts empty. Each editable kind — word, md, json, excel, csv, diagram, notebook — can be created, opened, edited and autosaved, and its content is there after the app restarts                                              |
| AC3  | A PDF, an image and a text file can be uploaded, opened in their viewers, and downloaded                                                                                                                                                |
| AC4  | Rename, move, trash, restore and purge work for files and folders. Names stay unique (`name (1).ext`). Moving a folder into itself is refused                                                                                           |
| AC5  | Search finds names and content. Recent files and stats are correct                                                                                                                                                                      |
| AC6  | Nothing is fetched from the network at runtime: Monaco, Excalidraw fonts and the pdf.js worker are local                                                                                                                                |
| AC7  | Claude and Codex agents can list, read, create, write, move, trash and restore. An agent's write appears in an open Drive view; a clean editor reloads, a dirty one shows the conflict hold, and a stale save never silently overwrites |
| AC8  | Every agent write keeps the replaced content. The Drive view lists versions for a file and restores one                                                                                                                                 |
| AC9  | Discussion sessions see only the seven read tools; a write is refused                                                                                                                                                                   |
| AC10 | The Drive page cannot navigate away or open windows. File content is served sandboxed. `drive:call` answers only the Drive view. The shell's CSP is unchanged                                                                           |
| AC11 | Every user-facing Drive string comes from an i18n key                                                                                                                                                                                   |
| AC12 | `pnpm check` passes. `drive-store` carries FlowDrive's storage tests ported to SQLite, plus tests for versions, staging, events and the envelope                                                                                        |
| AC13 | Unchanged: web tabs, terminals, note, progress, browser and project tools, and every existing test                                                                                                                                      |

## Units

### U1 — `packages/drive-store` (Codex, batch 1)

Owns `packages/drive-store/**`. Depends on `@chorus/drive-protocol` only. Must not
change any `package.json` or the lockfile; a missing dependency is reported.

```ts
export interface DriveStoreOptions {
  readonly directory: string
  readonly now?: () => Date
  readonly onEvent?: (event: DriveEvent) => void
}

export interface DriveStore {
  call<M extends DriveMethod>(method: M, args: unknown, actor: DriveActor): DriveResult<M>
  resolve(request: DriveResolveRequest): DriveResolveResult
  stagingDirectory(): string
  close(): void
}

export function openDriveStore(options: DriveStoreOptions): DriveStore
```

- Port every rule in FlowDrive's `src/storage/service.ts`: unique-name resolution,
  parent-cycle refusal, cascade trash and restore on exact `deletedAt`,
  restore-to-root, sibling ordering, empty-content seeding per kind, the
  `preview` and `searchText` projections (`preview.ts`, `searchable.ts`), search
  with snippets, stats and recents. Drop outbox, sync, access, device and collab.
- `call` validates `method` and `args` and never throws: errors become the envelope.
- Schema: `folders`, `files` (with `content_revision` and `blob_sha256`),
  `file_versions`, `notebook_assets`, and a `meta` table carrying a schema version.
  The unique indexes stay non-partial, so a trashed name keeps its slot.
- Versions: before an agent's content write, and before any `restoreFileVersion`,
  the replaced content is saved with its `contentRevision`, author and time. Keep
  the newest 20 per file.
- Staging: accept only a well-formed id that exists under `staging/`; hash, then
  move into `blobs/`. Purge removes a blob only when no row still references it.
- Events fire after commit, with whole objects, and `contentChanged` on updates.
- Tests: port `service.test.ts`, `projections.test.ts` and `csv.test.ts`, then add
  coverage for versions, staging, blob reference counting, events, the envelope,
  and invalid input.

### U2 — `apps/drive` (Codex, batch 1)

Owns `apps/drive/**`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` and `patches/` for
this batch. Depends on `@chorus/drive-protocol`.

- Copy FlowDrive's `src/`, `public/` assets and tests. Delete `src/server`,
  `src/collab`, `src/sync`, `src/routes/members`, `app/`, `collab/`, `mcp/`, `db/`,
  the server scripts, Docker and Caddy, and every caller of them listed in the
  challenge: `AppShell.tsx:16-28`, sync status in `useShellHeader.ts`, access actions
  in `driveQueries.ts`, `useTreeActions.ts` and `DriveTree.tsx`, `useProfile`.
- Rewire Document, Diagram and Sheet to their non-collab path and turn TipTap's
  undo back on. Md, Json and Notebook drop `useFileLock` and `useCanWriteFile`.
- Replace Next.js with a four-hook router shim (`useRouter().push`, `useParams`,
  `useSearchParams`, `usePathname`) over the History API, plus `React.lazy`.
  Routes: `/` → `/drive`, `/drive?folder=&q=`, `/drive/:id`.
- `src/storage/service.ts` keeps its exports and calls `window.chorusDrive`. It
  unwraps the envelope, throws `RevisionConflictError(current)` on
  `stale-revision`, and re-emits `drive:changed` on `bus.ts`. Pure helpers come
  from `@chorus/drive-protocol`. `blobUrl.ts` returns scheme URLs.
- Implement the conflict design above in every editor.
- Local only: `loader.config({ monaco })` with Vite worker imports; Excalidraw
  `EXCALIDRAW_ASSET_PATH` pointing at bundled fonts; the pdf.js worker via `?url`.
  The palette script becomes a pnpm patch for the exact Excalidraw version
  resolved, registered in `pnpm-workspace.yaml`.
- Vite with `base: './'`, `@vitejs/plugin-react` and `@tailwindcss/vite`. React and
  TypeScript follow the workspace. `tsconfig.json` extends `tsconfig.base.json`.
  The moved code passes the repo's typecheck, ESLint and Prettier.
- Versions UI: the file menu lists `listFileVersions` and offers restore.
- Strings may stay hardcoded in this unit; U5 converts them.

### U3 — host (Codex, batch 2, after U1)

- Engine: a `DriveIpc` registered with `registrar` in `serveEngine`
  (`apps/engine/src/server.ts`, beside `GitIpc`), answering `drive:call` and
  `drive:resolve`. `ChorusRuntime.open` opens the store at `<userData>/drive`;
  `runtime.close()` closes it after `services.drain()`. Store events push
  `drive:changed` to every peer.
- Main: one `registerSchemesAsPrivileged` call covering `chorus-note` and
  `chorus-drive`; `session.fromPartition(DRIVE_PARTITION).protocol.handle` serving
  the app (SPA fallback to `index.html`), content and assets; a `drive-surface.ts`
  owning one view per main window, its guards, permission handlers, overlay
  participant and geometry; `ipcMain` handlers for `drive:call` and `drive:stage`
  gated on the view's main frame; `drive:changed` forwarded once, from the main
  window's engine client.
- Preload: `apps/desktop/src/preload/drive.ts`, its own entry in
  `electron.vite.config.ts`, importing only `electron` and types.
- Shell: `HostCapabilities.drive` (true on desktop, false in the extension), the
  rail button beside `QuickRail.tsx:316`, a `DriveStage` beside `WebTabStage`,
  exclusive with web tabs, and translated strings in `en.json`.
- Build: `apps/drive` is a workspace dependency of desktop; `extraResources`
  ships `../drive/dist` as `drive`; `pnpm dev` and the e2e harness build it;
  `drive-store` and `drive-protocol` are aliased in `apps/engine/build.mjs` and
  `electron.vite.config.ts`.

### U4 — agent tools (Codex, batch 3, after U3)

Every site listed by the challenge: `agent-protocol/src/drive-tools.ts`,
`SessionOpts.drive`, `adapter-claude/src/drive-tool.ts`, the server list,
`readableTool` and the auto-allow list in `claude-adapter.ts`, `driveFor` and the
dynamic-tool namespace and dispatch in `codex-adapter.ts`, `discussionOpts` and
`sessionOptsFor` in `runtime.ts`, and the tests that list namespaces exactly
(`tool-free.test.ts`, `project-tools.test.ts`, `progress-tool.test.ts`).

- 16 tools: read `list`, `list_all_folders`, `search`, `recent`, `stats`,
  `list_trash`, `read_file`; write `create_folder`, `update_folder`,
  `trash_folder`, `restore_folder`, `create_file`, `write_file`, `move_file`,
  `trash_file`, `restore_file`. Descriptions and per-kind content rules are ported
  from `flow-drive/mcp/tools.mjs`, with the diagram normalisation from
  `collab/apply.mjs` and commit `a027dac`.
- Agent writes use the actor `{ kind: 'agent', agentId, conversationId }`, which
  is what makes the store keep a version.

### U5 — translations (Codex, batch 2, after U2)

Owns `apps/drive/src/**` except storage. `i18next` and `react-i18next` set up as in
`apps/desktop/src/renderer/src/i18n/index.ts`, `apps/drive/src/i18n/en.json` with a
key test, and engine error codes mapped to translated messages page-side.

### U6 — verification (Claude)

`pnpm check`, then a driver `apps/desktop/e2e/drive-drive.mjs` on a copy-free temp
profile that opens Drive from the rail, exercises AC2–AC5 and AC8 through the
page, writes through the engine as an agent and watches the open view (AC7), and
confirms no network request leaves the Drive partition (AC6).

## Final Flow

```mermaid
sequenceDiagram
  participant A as Agent
  participant S as drive-store (engine)
  participant M as Desktop main
  participant P as Drive page
  participant E as Open editor
  A->>S: write_file(id, content)
  S->>S: keep old content as a version, write, contentRevision+1
  S-->>A: file
  S->>M: drive:changed (file.updated, contentChanged)
  M->>P: drive:changed
  P->>E: bus.emit
  alt editor clean
    E->>E: reload content, adopt revision
  else editor dirty
    E->>E: conflict hold: reload theirs or overwrite
  end
  E->>S: save(ifMatchContentRevision = old)
  S-->>E: stale-revision + current → conflict hold
```

## To check during the build

- Univer fetching fonts or locales at runtime.
- `'wasm-unsafe-eval'` and `blob:` workers being enough for pdf.js and Monaco.
- pdf.js range requests against the scheme handler.
- TipTap link protocol filtering in the installed version.
- Which FlowDrive dependencies need `allowBuilds`.
