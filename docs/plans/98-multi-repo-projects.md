# Multi-repo projects: one project, several repos, every box follows the chosen one

## Status

| Unit                                                                      | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Review                                                                    | 2026-12-10: codex checked the first draft against `d592197`, read-only — seven blockers and seven should-fix findings. claude confirmed every blocker in the source before this revision; the should-fix findings were taken on codex's evidence. See Corrections from review                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Phase 1 — discover repos, status chips                                    | Implemented 2026-12-10 by claude: `discoverRepos`, `readTopLevel` and `mapLimit` in `packages/workspace`, `ProjectRepos` and `ReposIpc` in desktop main, `isProjectClosed` on the runtime, engine wiring, the `repos:state` channel and push, the status chip row in the project header. Reviewed by codex file by file, read-only — three blockers (a removed checkout still resolvable and read, a released entry still answered and published, the extension parity test's exact waived list) and six should-fix findings; claude confirmed the blockers in the source and applied all nine. Verified 2026-12-11: typecheck passed (26 tasks); lint clean on every changed file (the one error it reports, `server.ts:750`, is from `7f3a3ad` and already on `main`); Prettier clean on every file written here (`styles.css` fails only on a selector already unformatted at `HEAD`); 64 tests passed across discovery, `ProjectRepos`, parity, the pane, i18n and git. Installed with `app:install`; the running engine was byte-identical to the installed one and carried `repos:state`. Seen by the user: TPA's header showed all twelve repos as status chips on one scrolling line with the expected branches and changed counts, and MOBILE showed none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Phase 2 — settings belong to the folder (migration 28, import, ports)     | Database part implemented 2026-12-11 by claude: migration 28 (create-only), `RepoSettingsStore` in `packages/event-store/src/repos.ts`, `ProjectStore` reading and writing through it. Browser settings version 2 moved to Phase 3c (decided 2026-12-11). Reviewed by codex file by file, read-only — three blockers (relocate deleting a destination's settings, the import not comparing `canonical_root`, read-only profiling writing the import) and six should-fix findings; claude confirmed them in the source and applied all nine. Verified 2026-12-11: typecheck passed (26 tasks); lint clean on the eight changed files; 284 event-store tests passed. Installed with `app:install`; the running engine was byte-identical to the installed one. On the user's own database (13 projects, schema 27) migration 28 ran after the `chorus.v2.pre-v27.db` snapshot, the import wrote 13 folder rows and 7 port rows, and every project's origin, port, access, env var and run commands read through the new tables matched a read-only snapshot taken before the install, field for field                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Phase 3a.1 — the Git box acts on the named repo                           | Implemented 2026-12-11 by claude: `repo` on every Git request, `GitBoxService` resolving each request to a place through `ProjectRepos`, review state and locks per repo, the busy guard and "Checked out in" across projects, `GitPanel` and `GitReview` passing a repo. Reviewed by codex file by file, read-only — four blockers (the editor's review state requiring `repo`, the busy guard missing undiscovered projects, a relocate pairing a new key with an old folder, a close losing to a pending read) plus a broken revision test and six should-fix findings; claude confirmed them in the source and applied all but two that predate 3a.1 (see below). Verified 2026-12-11: typecheck passed (26 tasks); lint clean on every changed file (the one error, `server.ts:751`, is `7f3a3ad`'s and on `main`); 250 tests passed across the Git box, the repo service, the editor preload and surface, `GitReview` and parity. Installed with `app:install`; the running engine was byte-identical to the installed one. Seen by the user: a single-repo project's Git box, branches, merge requests and "Checked out in" as before, a review's diff opening in that project's editor, and the multi-repo TPA project's Git box saying Git per repository is not available yet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Phase 3a.2 — review diffs in the editor carry the repo                    | Implemented 2026-12-11 by claude: `repoPath`, the repository's place in the project, on the editor's Git requests and review state; `ProjectRepos.resolvePath`; a child repository's diffs opening in the project's editor; review URIs naming the place (`review-address.ts`); the editor's Merge Request section following the review last opened in it; the selection chip's `git -C <repo>` hint. Reviewed by codex file by file, read-only — three blockers (channels accepting `repoPath` and dropping it, a restored comparison matched by one side only, an older desktop build opening a child diff against the parent folder) and eight should-fix findings; claude confirmed them in the source, applied the blockers and six should-fixes, moved one (a recreated surface recovering a child's section) to Phase 3d, and put one older than this phase on the board as C-073. Codex's re-check of those fixes found one more blocker (two files in a child repository sharing one review URI) and three should-fixes; claude applied the blocker and two of them (an earlier failed open undoing a later success, a Windows drive path passing validation) and kept the POSIX quoting the third asked to change. A third check found three narrower should-fixes (a late success left behind by an earlier rollback, a `//server/share` root, a literal `\` in a child path) and two nits, all applied without a further review round, as the user decided. Verified 2026-12-11: typecheck passed (26 tasks); lint clean on every changed file; 389 tests passed across the Git box, the repo service, the Git and workbench contracts, review addresses, the editor context, i18n, the editor preload and surface, IPC, `GitReview` and parity, including the section-switching tests for both settle orders. Installed with `app:install`. Seen by the user: a single-repo project's review diffs, "Open all changes", the Source Control Merge Request section, the selection chip's unchanged `git show` hint, the editable right side, a restored review tab and the multi-repo TPA project's Git box all as before                                                                                                                                                                                                                                                                                                                       |
| Phase 3b.1 — folder settings read, run and Traffic per repo, folder lease | Split from Phase 3b by the user 2026-12-11 after a read of `project-run.ts` and `project-traffic.ts` (see Phase 3b). Implemented 2026-12-11 by claude: settings read and written by folder, run and Traffic keyed by project and repository end to end, `FolderLeases` with `owned-elsewhere`, the runtime reading a child's folder through `ProjectRepos`; the renderer still passes no repo. Reviewed by codex file by file, read-only — eight blockers, seven should-fix findings and a nit; claude confirmed the ones touching existing projects and the tests and applied five fixes (the lease keyed by host, the Traffic test fixtures and a child capture test, the explicit-root test, `TerminalView` keeping the repo, snapshot and readBody answering only their own subscription); the shared-folder and boundary findings moved to 3b.1b, three older ones to the board. A re-check of those five found one more should-fix (a body read finishing after its subscription was replaced) and three nits; claude applied all four. Verified 2026-12-11: typecheck passed (26 tasks); lint clean on every changed file except `server.ts:754`, which is `7f3a3ad`'s and on `main`; 593 tests passed across the event store, repo service, runner, Traffic registry, run and Traffic IPC, project service, terminal service, main and shared IPC, project read, terminal stream, `TerminalView`, `TrafficPanel` and i18n, and after the last fixes 89 in the runner and Traffic IPC. Installed with `app:install`. Seen by the user: a single-repo project's run, Traffic during the run with a request's detail and decoded body, Stop and Restart, manual Traffic start and stop, a run-command change, and TPA's run box and Traffic panel, all as before                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Phase 3b.1b-i — folder settings                                           | Split from 3b.1b by the user 2026-12-11. Implemented 2026-12-11 by claude: forget keeps and relocate copies a shared folder's settings, Traffic writes merge into the folder's current row with other views refreshed and binding changes refused while another project listens, run-command changes reach every view of the folder. Reviewed by codex file by file, read-only — three blockers (the parent lookup missing `/` and a POSIX backslash, a child folder's row outliving its last parent, relocation during a live listener), three should-fixes and three nits; claude confirmed them in the source, found the parent-relocate gap beside them, applied the blockers and two should-fixes, moved the Traffic panel's drafts to 3d and a saved port missing from a new view to the board as C-077. A re-check found four more blockers (a parent name ending in `\`, child keys in the wrong path style, a project moved into its own child, relocation during a re-bind) and two should-fixes (a bind settling after a shared write, a run-only holder failing a save); claude applied them all, with the relocate message naming the editor, and the user chose to go to the test pass without another review round. Verified 2026-12-11: typecheck passed (26 tasks); lint clean on every changed file except `server.ts:755`, which is `7f3a3ad`'s and on `main`; 308 tests passed across the event store and folder store, Traffic registry and IPC, run IPC, repo service, runner, project service and i18n. Installed with `app:install`. Seen by the user on MOBILE and TPA: a Traffic variable edit saved, capture during a run and Stop, a run-command change, TPA's boxes as before, and relocation refused with the new message while the editor's proxy was up                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Phase 3b.1b-ii — lease and lifecycle                                      | Implemented 2026-12-11 by claude: lease holders carry a check and gone ones are dropped before another project is refused, a teardown that leaves the group keeps the run's lease, a dropped child stays reachable for run state, Stop and Stop recording and Traffic attach and stop while it lives, and the run and Traffic refusals name the owning project and what frees the folder. Reviewed by codex file by file, read-only — two blockers (a forgotten run's lease lost when the engine exits idle, and a Stop left on screen after another project's check marked the owner's run gone) and six should-fixes; claude confirmed them all in the source and applied, with the user's approval, a check that never changes the owner's run, a hold while a Restart waits to relaunch, a lease kept through a Traffic rebind, and the test and plan nits; the idle-engine and reused-group cases were recorded as limits, the dropped child's hidden Stop moved to 3d, its stale proxy settings to the board as C-078, and a failure kept through a source change left as it was. Typecheck passed (26 tasks); lint clean on every changed file except `server.ts:757`, the same `7f3a3ad` line as before, moved by two lines; 243 tests passed across the lease, runner, Traffic registry and IPC, run IPC, the Traffic panel and i18n. Installed with `app:install`. Seen by the user on MOBILE: a run, Stop, Restart and a Traffic capture as before; TPA's boxes ask for setup as before, since its own folder has no saved run commands or Traffic address                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Phase 3b.1b-iii — terminal boundaries                                     | Implemented 2026-12-11 by claude: every terminal request for a run or shell terminal is checked against the asking window, a detached window gets only its own project's terminal output, a Traffic terminal source is a global terminal or the project's own, and a terminal's lines reach every capture that chose it. Reviewed by codex file by file, read-only — four blockers (`terminal:clear` and `terminal:describe` unchecked, and three in the build gate, whose `build` is the shared install record's, not the desktop's) and four should-fixes; claude confirmed them in the source and, with the user's approval, covered every `terminal:` channel with a ref, limited a held terminal to detach and ack for its own epoch, and moved the build gate to 3b.1b-iv with codex's paths; the cached-reconnect replay went to the board as C-079. Typecheck passed (26 tasks); lint clean on every changed file except `server.ts:760`, the same `7f3a3ad` line as before; 85 tests passed across the engine peer, Traffic registry, Traffic IPC and run IPC. Installed with `app:install`; committed on the user's approval, with no hand-check result reported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Phase 3b.1b-iv — mixed builds                                             | Moved out of 3b.1b-iii by the user 2026-12-11, after codex's review. Implemented 2026-12-11 by claude: every hello carries a `repos` capability from `EngineClient`, and an engine refuses a hello without it with `restartRequired`, even while busy. Reviewed by codex file by file, read-only — three blockers (a refused client could shut down an engine in use, a hello older than the newest secret key cannot be refused cleanly, and the plan's claim that an engine sends child state only when asked) and four should-fixes; claude confirmed them in the source and, with the user's approval, refused `shutdown` from a window refused only for the capability, made the old-client test omit the field and check the refused socket itself, corrected the plan and added a 3d engine check; C-080 and C-081 went to the board, and the replay-cache key was left as it was. Typecheck passed (26 tasks); lint clean on every changed file except `server.ts:769`, the same `7f3a3ad` line as before; 29 tests passed across the engine server, client and peer. Installed with `app:install`; the user relaunched Chorus, reloaded VS Code, checked a run and a terminal on MOBILE and reported it done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Phase 3b.2 — shells                                                       | Split by the user 2026-12-11: shells only; editor terminals moved to 3b.4. Implemented 2026-12-11 by claude: a project shell can open in a child repository, with that child's folder, Traffic variable and label, and the pane takes the chosen repository for its run and new shells; a shell saved without one stays in the project's own folder. Reviewed by codex file by file, read-only — two blockers (the main process's `TerminalRef` and `TerminalView` both dropped a shell's repo, so a child shell would have opened in the parent) and seven should-fixes; claude confirmed them in the source and, with the user's approval, carried the repo end to end, keyed engine attachments by `terminalRefKey`, made an invalid saved repo drop instead of failing the restore, and made the runtime and pane tests prove discovery order, cwd, env and labels; relocation, labels without the embedded editor and the capability for child shells went to 3d, a close during a pending attach to the board as C-082, and a reused shell id was left as it was. Typecheck passed (26 tasks); lint clean on every changed file except `server.ts:769`, the same `7f3a3ad` line as before; 406 tests passed across project shells, terminal, terminal stream, the pane, TerminalView, store, layout, open-projects, the engine peer and i18n. Installed with `app:install`; the user relaunched Chorus and checked shells and a run on MOBILE and TPA, and reported it done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Phase 3b.3 — dev port                                                     | Implemented 2026-12-11 by claude: a dev port can be set by hand in the run settings, saved as the folder's `dev` port row through one refusal rule shared with Traffic, with the next free port from 32000 as placeholder and a refusal naming the holding project; the run and the project's shells get `PORT` and `RCT_METRO_PORT`. Reviewed by codex file by file, read-only — three blockers (a dev port could be reassigned while its run still listened, five tests expected the old behaviour, and a panel mock returned undefined commands) and six should-fixes; claude confirmed them in the source and, with the user's approval, refused changing a dev port while its run is live, gave refusals a reason, made `run:configure` need a field and save the port first, widened the suggestion and dropped it while legacy ownership is unknown, guarded the field's saves and hid it from older engines, added child-and-parent env tests and aligned the plan; a Traffic variable named `PORT` was recorded as a known limit, and a stale placeholder, the panel test's interpolation and the deferred transactions were left as they were. Typecheck passed (26 tasks); lint clean on every changed file except `server.ts:771`, the same `7f3a3ad` line as before; 281 tests passed across the store, runner, run IPC, project shells, the panel and i18n. Installed with `app:install`; checked on MOBILE through the app, Chorus left running: 32000, MOBILE's own Traffic port, was refused naming MOBILE; 32001 was saved while the old run was live; 32002 during the run was refused with "Stop the run"; after Stop and Run, Metro listened on 32001 with `PORT` and `RCT_METRO_PORT` 32001; a new shell printed `32001 32001`. Seen: after a refusal the field keeps the refused number                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Phase 3b.4 — editor terminals                                             | Split from 3b.2 by the user 2026-12-11; starts with a spike for a launch hook. Spike read by claude 2026-12-11, nothing run: the terminal profile resolver sees each editor terminal's cwd before launch, and the env it adds reaches the server. Decisions recorded below. Implemented 2026-12-11 by claude: `services.ts` replaces the terminal profile resolver, which asks main at launch for the variables of the deepest known folder containing the terminal's cwd, starting a child's listener first; restored terminals ask once with their saved cwds before the editor starts; the settings write, its push and the `editor.refreshTerminalEnv` refresh path are gone, and `shellEnv` and editor terminals share one per-folder variable set. Reviewed by codex file by file, read-only — five blockers (a relaunch kept stale values, a restore overwrote a value the terminal had of its own, removal did not stop the lookup, mixed builds lost the variable, and two test fixtures were wrong) and three should-fixes; claude confirmed them in the source and, with the user's approval, made Chorus's values win with what it applied taken back on a relaunch, renamed the operation with a fallback to the old one, added the removal guard, matched folders by real path and gave nothing outside the project, followed `terminal.integrated.cwd`, and batched and bounded the asking. Re-reviewed by codex — three blockers (clearing a port lost a profile's own value, a restore could strip another terminal's value, and an older desktop on the new engine lost its variable) and three should-fixes; with the user's approval, a record in each terminal's environment replaced the per-environment memory and the issued values, a capability refuses older windows at admission, folders match by `canonicalPath` and the native separator, the cwd follows the server's rules, and the deadline reaches the engine client. Re-checked by codex — two restore blockers (an unset value exported as text and a value from settings lost; the old issued record outliving the migration) and five should-fixes, all fixed with the user's approval. Tested 2026-12-11: typecheck clean once `terminalEnvAt` returned mutable lists to match the contract; lint clean on the changed files apart from the earlier `server.ts` void-return error; 9 named test files, 417 tests, pass. Installed 2026-12-11; not yet hand-checked |
| Phase 3c — browser and devtools follow the chip                           | Implemented 2026-12-11 by claude, deciding alone under the user's instruction that day to build the rest of the plan without stopping (they test once it is all in): a browser page, its console and its favorites and last address belong to `(project, repo)`, keyed by the folder. Typecheck clean; lint clean on the changed files; `browser-settings`, `browser-console`, `browser-surface` and `console-ipc` tests, 132, pass. Reviewed by codex together with 3d, since nothing reaches a child's browser before 3d's chips                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Phase 3d — agents; chips become selectable                                | Implemented 2026-12-11 by claude, deciding alone under the user's instruction to build the rest without stopping: chips select the repository Git, Run, shells, Traffic, the Browser and devtools follow; agents get the repository roster and an optional `repo` on every project and browser tool; a new client capability. Reviewed by codex together with 3c, read-only — six blockers (a child-first write hid a project's saved favorites, relocating deleted a project's browser settings, a saved child shell reached an older engine that opened it in the root, a name shared by parent and child picked the wrong page, permission could change while a repo was resolved, and a run another project owned read as idle) and eight should-fixes; claude confirmed them in the source and fixed all but one, recorded below as a known limit. Typecheck clean; lint clean on the changed files apart from the two older `7f3a3ad` errors; the whole vitest suite, fresh after the fixes: 5,838 passed, 4 skipped. Not yet installed or hand-checked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Phase 4 — worktrees: chips, copied settings, files, install               | Implemented 2026-12-11 by claude, deciding alone under the user's instruction to build the rest without stopping: discovery lists registered worktrees inside the root under their main checkout; migration 29 records each worktree's setup; a new worktree gets its main checkout's settings with its own Traffic and dev ports, the files `.worktreeinclude` lists and git ignores, and its packages installed just before its first Start. Reviewed by codex twice with Phase 5, read-only; claude confirmed and fixed every blocker and recorded the rest as known limits (the two review sections below). Typecheck clean; lint clean on the changed files apart from the two older `7f3a3ad` errors; Prettier clean; the whole vitest suite, fresh after the third review's fixes: 5,857 passed, 4 skipped. Not yet installed or hand-checked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Phase 5 — overviews: Git across repos, Traffic **All**                    | Implemented 2026-12-11 by claude, deciding alone under the user's instruction to build the rest without stopping: a list of every repository above the Git box with Fetch all and Fast-forward all, and an **All** view in the Traffic box that merges every repository's requests. Reviewed by codex twice with Phase 4; same gate as Phase 4: 5,857 passed, 4 skipped. Not yet installed or hand-checked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Phase 6 — project browser tabs, independent of the chip                   | Approved by the user 2026-12-12 and implemented by claude the same day (6a main storage, 6b Console and agents, 6c tab strip). Typecheck clean across the repo; lint clean on the changed files apart from codex's open errors and the older `7f3a3ad` one; Prettier clean on claude's files; the whole vitest suite passed apart from one fixture missing `browserTabs`, fixed and rerun. Not installed or hand-checked; the tab strip in `BrowserPanel` and the host ports' focused-tab wiring have no unit tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

## Where Phase 6's code differs from this plan

- **Gathering favorites skips other projects' folders.** TPA's folder holds `tpa-mobile`, which is
  also MOBILE's own folder; `browserPlace` now answers every other project's own folder
  (`others`), and a folder inside any of them is left alone, so TPA never takes MOBILE's
  favorites.
- **The focused tab is the one shown last.** Main notes when a tab's panel last became active
  (`activated`); a tab never shown does not count, so agents fall back to the newest page until a
  tab has been focused.
- **Agents' Console calls keep no `repo` anywhere.** The desktop's host ports pick the focused tab
  (`focusedTab`), the engine stops sending `repo` and `console.pages` is gone. `browser-tools.ts`
  is back to its committed text.
- **The first tab is made when a project is first shown** and the layout is saved at once, so the
  address it took from the folder survives a restart.

## Where Phase 5's code differs from this plan

- **The Repositories box** sits immediately before Git in the project row. It lists every
  discovered checkout with its saved default run command. Selecting a row sets the target for
  Git and Traffic. Every row has its own Run or Stop button beside the command. Starting or
  stopping a checkout keeps the current selection. That button keeps the earlier run button's
  look — `⇄`, "Run <command label>" or "Stop", red with a live dot while the row's command is
  starting or running (the user's call, 2026-12-12). Edit selects the row and opens its settings
  dialog on Capture. Set up Run opens Command in the same dialog. Projects without a repository
  box have Run and Edit in the header. Traffic shows HTTP calls, search and request details.
- **No Project folder choice** (the user's decision, 2026-12-11): a multi-repo project's own
  folder is not a repository, so neither the Repositories box nor Search offers it, and a project
  with nothing chosen selects its first repository. Agents' tools list only the repositories
  there, so an omitted `repo` names the choices instead of reading the root. A single checkout's
  own root, with its worktrees, stays a choice under its own name.
- **No Search** (the user's decision, 2026-12-12): each card shows its Git line itself — branch,
  ahead or behind, changed count, and the last Fetch or Fast-forward result — so the search popup
  and `RepositoryPicker.tsx` are gone. A card stacks the name, the Git line and the saved command,
  with Run or Stop and Edit at the right of the name. Fetch all and Fast-forward all sit in
  the box's header and call `git:fetch` and `git:sync` for every repository in turn. A chosen
  repository that discovery no longer finds stays listed as missing until another is chosen.
  Git and Traffic show their current scope in the tab title.
- **The Repositories box is resizable** like Git and Traffic: it opens at 500px, its width is
  kept per project (`repositoryWidths`, floor 300px), and a double-click on the row's divider
  resets it.
- **Traffic All** (`TrafficAll.tsx`) is a toggle beside the Traffic tab. Main keeps one Traffic
  subscription per document and repository, so the shown repository's `TrafficPanel` stays
  mounted and shares its stream (`onStream`) while hidden, and
  **All** subscribes to every other repository, queueing pushes that arrive before their attach
  answers, acknowledging each, and taking a snapshot after a resync. Rows carry no time, so
  repositories interleave in the order the view first saw their rows; within a repository they
  keep their order. A row opens the existing request inspector with its repository and
  subscription.
- **Not in All**: a multi-repo project's own folder, which is not a repository; and the path
  prefix a person hid in one repository's panel.
- **Traffic lists every call it holds** (the user's decision, 2026-12-12): the "Last N calls"
  selector is gone and only Clear empties the list. Main still keeps at most 1,000 calls per
  project and 4,000 overall (`project-traffic.ts`), dropping the oldest past that, by the user's
  choice to keep those limits.

## After codex's third review — the review fixes and Phases 4–5 again

Codex re-reviewed read-only once more and reported blockers only, as asked; its should-fixes
and nits are recorded below as known limits. Claude confirmed each blocker in the source and fixed
it:

- **Relocating browser settings** computes every move from the folders as they were, removes the
  sources before writing the targets, and refuses the whole move — keeping the old folder mapped —
  when a target is not a valid folder, a merge would pass 48 favorites, or the table would pass
  its entry cap. A folder no longer moves onto another folder that is itself moving.
- **Folder settings are no longer pruned** by desktop main: `prune` drops only projects and web
  tabs. A folder entry outlives its project, which is what keeps a re-added folder's favorites.
- **A project's own folder** is kept when another project holds it, its parent or any ancestor
  (`heldByAnother`, which also takes `parentKeyOf`, so a parent stored without a trailing
  separator still counts), on both relocate and remove.
- **Copying a folder's settings** to another project no longer copies its worktree setup record,
  so the copy is set up for itself.
- **First Start of a worktree** in a local project whose main checkout is in the same project
  waits for the setup, retries it once, and fails the Start (`spawn-failed`) if the ignored files
  were still not copied. A source file the copy cannot read now fails the copy instead of being
  skipped; only a file that vanished is skipped.
- **The install** is recorded only after the run holds its process group, and a store error while
  recording it leaves the launched run running.
- **Traffic attach** rechecks the document after resolving the repository, so a window closed
  meanwhile gets no subscription.
- **Known limits, recorded rather than fixed**:
  - Forgetting a standalone project drops its legacy browser entry even when that entry's
    favorites were too many to merge into the folder, so those favorites go with it.
  - An inward relocation leaves a saved chip alone when it already names a path under the new
    root, even if that path was the old one's child by coincidence.
  - A project whose own folder is a worktree gets no setup and no install on Start; only a
    worktree chosen as a chip does.
  - The Traffic setup form applies a reply's capture state before checking for newer edits.
  - A worktree seeds its browser from the main checkout's folder entry whenever one exists, even
    one holding only a last address, so favorites still only in the main's legacy project entry
    are not copied.
  - The Git overview's ahead and behind counts follow a fetch made outside Chorus only once the
    repository's branch or changes move.

## After codex's review of the 3c/3d fixes and Phases 4–5

Codex re-reviewed read-only: eight blockers and nine should-fixes. Claude confirmed them in the
source and fixed all but one:

- **Browser settings are never lost to a move or a merge**: a merge that would pass 48 favorites
  leaves both entries as they are; relocation is all-or-nothing, keeps whatever another project's
  folder contains, and on failure keeps the old folder mapped, so the next refresh tries again;
  only the moving project's pages are retargeted. (The third review removed folder pruning
  altogether.)
- **Folders nested under a project** — worktrees under `.claude/worktrees` — move and are
  forgotten with it, setup records included, and copy without them (third review), unless another
  project's folder contains them
  (`relativeKeyOf`, `heldByAnother`); setup is not recorded while legacy Traffic ownership is
  unknown, so its ports are given later.
- **First Start** waits for the worktree's setup; the install line is `install || exit $?`, so a
  failed install stops before any of the saved command; the install is recorded only once the
  terminal accepted the launch, and an error preparing it fails the Start. A failed git scan now
  fails the file copy, which is retried, and a destination is checked before folders are made.
- **Agents** list and address a single checkout's worktrees; Traffic reads prefer the asking
  project's own retained capture unless the owner is capturing live.
- A new worktree's browser seeds from its main checkout's **legacy** project entry too.
- The Traffic setup form respects newer edits; a relocation is **never applied twice** to a layout
  saved after an inward move; **All** reattaches after a reconnect, ignores a stream that belongs to
  the previous chip, prunes what it remembers and orders rows by a counter; the hidden panel is
  really hidden, and Run's setup leaves **All**; the Git overview rereads when a repository's
  branch or changes move and shows a row's failure.
- **Known limit, recorded rather than fixed**: a desktop of this build admitted by a busy engine
  older than Phase 3b.2 gets every restored shell without its repository, because that engine's
  layout parser drops it; those shells open in the project's folder until the engine is replaced.
  Nothing on the desktop can tell them apart once the field is gone.

## Where Phase 4's code differs from this plan

- **Discovery** (`packages/workspace/src/repos.ts`): `readWorktrees` parses
  `git worktree list --porcelain -z`; the first entry is the main checkout and names
  `worktreeOf`; bare and prunable entries and anything outside the root are dropped. A single
  checkout lists its worktrees after itself; a multi-repo project lists every checkout's, each main
  before its worktrees (`arrangeRepos`). A sibling worktree that is also a direct checkout keeps its
  checkout entry and gains `worktreeOf`, so the count of checkouts — and the shape — is unchanged.
- **A single-repo project with worktrees shows chips**, its own checkout first. An omitted repo
  still resolves to the checkout (`ProjectRepos.resolve` looks it up by key rather than taking
  the only repo), and choosing the checkout's own chip clears the selection, because a shell that
  names the project's own folder is refused (3b.2). A worktree's chip is marked `↳`. `RepoInfo`
  gains an optional `worktreeOf`.
- **Setup** runs when discovery first sees a worktree whose main checkout is in the same project,
  one folder at a time (`ChorusRuntime.setUpWorktree`), and records each step in `repo_setup`:
  `seedWorktree` copies the main checkout's settings row only when the worktree has none, takes a
  new Traffic port after the main's when the main has one, and a dev port from 32000; then
  `copyIncludedFiles` (`packages/workspace/src/worktree-files.ts`) copies what `.worktreeinclude`
  lists and git ignores. Ignored entries are read with `--directory`, so an ignored folder counts
  its files without listing all of `node_modules`; `node_modules` paths are never copied, as they
  are installed; symlinks are skipped, both ends stay inside their checkouts, and every file is
  created exclusively.
- **Browser settings** for a new worktree are its main checkout's, copied on the worktree's first
  read: favorites as they are, and the last address unless it is on this machine — desktop main
  does not know the worktree's dev port, so a `localhost` address is dropped rather than pointed at
  the main's server.
- **The install** prefixes the run's own script: `<manager> install && <saved command>`, in the run
  terminal, so the command follows only if the install succeeds and the saved commands are
  untouched. The runtime answers only for a worktree's first Start with `package.json` and no
  `node_modules`, records `install_started_at` atomically, and never retries. **`install_exit` is
  not recorded**: one script reports one exit, and the run's exit already shows the failure.
- **Not done**: discovery's watch is still on the root folder only, so a worktree added under
  `.claude/worktrees` appears on the next focus refresh rather than at once.

## Where Phase 3d's code differs from this plan

- **Chips are clickable where the project's listing carries `folder`**, which only an engine of
  this build sends, rather than on a capability in the engine's welcome: a desktop admitted by an
  older busy engine keeps chips status only. The embedded editor is still required.
- **Selection** is `selectedRepos` in the workspace snapshot and `selectedRepo` in a project's
  slice, so it travels to a detached window and back and goes with its project. Clicking the
  selected chip clears it, which shows the project's own folder again. A selection the folder no
  longer holds stays selected and shows as a struck-through chip that clears it; it is never
  replaced by another repository, and the boxes refuse it.
- **The boxes**: `GitPanel` and `TrafficPanel` are keyed by `(project, repo)` and given the repo,
  so a chip change remounts them rather than mixing two folders' drafts; every Traffic and run
  call that takes a repo gets it, the request inspector included. `useProjectRun` follows the
  selected repo; the run slot and new shells already did (3b.2). A repository's browser is
  created the first time its chip is selected and kept, hidden, after; devtools follows the
  selected repository's browser (`browserUnit`, now in `workspace/layout.ts`).
- **Agents**: a multi-repo project's instructions list each repository's name and path, from what
  discovery knew when the session started. Every `chorus_project` and `chorus_browser` tool takes
  `repo` — a name, a path or an id. Omitted where there are several, the reader uses the only one
  with a run (`read_terminal`), with captured requests (`read_traffic`), holding the capture
  (`read_request`) or with an open page (`read_console`, `run_javascript`); with none, the
  project's own folder; with several, it refuses and names them (`chooseUnit`,
  `project-read.ts`). **`read_traffic` does not merge rows across repositories** as the plan
  said: one answer per capture keeps `captureId` meaningful, and the refusal names the choices.
- **The console's host calls carry the repo**, and a new `console.pages` lists the repositories
  with an open page. Their parameter schemas are not strict, so an older desktop would drop the
  repo and read the project's own page: a new client capability, `repo-consoles`, is required, and
  the engine refuses a desktop from before this phase.
- **Traffic fields** refresh from incoming state while untouched and save on blur or Enter only
  when edited (`touched`), so one folder shown in two projects cannot undo the other's change.
- **A live run in a repository that can no longer start one** keeps its run box and gets a Stop
  beside "Run is not available here"; it shows "Retry stop" while cleanup is pending.
- **A relocated project's selection and child shells follow it**: when a project's listed folder
  changes, `relocateRepos` rewrites the selected repository and saved child shells from the old
  folder to the new.
- **After codex's review**, all confirmed in the source:
  - a project's old browser entry **merges** into a folder a child view already wrote — the
    folder's address, the old favorites added with their ids, duplicate addresses skipped
    (`merged`, `adopt`);
  - **relocation moves browser settings before pruning** — every folder under the old root to
    the new one, copied rather than moved where another project still shows it — and rewrites the
    folder of every attached page (`BrowserSettingsStore.relocate`, `BrowserSurfaces.relocate`,
    detected in desktop main's `refreshProjects`);
  - a **saved child shell is mounted only where the listing carries `folder`**, the same signal
    as the chips, so an older engine never opens it in the root;
  - an agent's `repo` matches an **exact id or path first**, and a name only when one repository
    has it, otherwise the refusal lists the paths;
  - the console tools **check again after resolving** the repository;
  - reads go to the **project that owns the folder** (`ReadUnit.source`, from the folder lease),
    so TPA reads `tpa-mobile`'s run while MOBILE runs it;
  - an automatic choice counts **only a live run and HTTP rows**, and a capture no repository
    holds answers `cleared`;
  - DevTools keeps **one geometry revision per browser**, so returning to a repository shows its
    DevTools again; a repository discovery dropped **loses its browser**;
  - a **slice remembered while the project was closed** gets the session's relocations applied
    when it comes back (`relocatedSlice`);
  - a Traffic reply **never overwrites a newer edit**, and a failed save can be tried again
    (`edits`);
  - a **write that shrinks the settings file** passes the favorites budget;
  - roster names and paths are **JSON-quoted**;
  - **Live** follows the selected repository's own capture; a `\` is part of a name in a POSIX
    folder.
- **Known limits, recorded rather than fixed**: a recreated editor surface still shows the
  project's own folder's merge request section until a child's diff is opened again from the Git
  box — recovering it needs the editor to report its restored review tabs' place to main and have
  it checked against discovery before the first read; a detached window's copy of the selection
  and shells is not rewritten on relocate; relocations are remembered for the session, so a
  layout kept across an app restart is not rewritten; an older engine still strips a child
  shell's repository when it saves the layout; a shell's repository label needs the embedded
  editor, which is the only place a child shell can be made.

## Where Phase 3c's code differs from this plan

- **The folder key comes from the engine.** `project:list` gains an optional `folder` per project,
  the engine's `(host, canonical_key)` for its own folder (`ListedProject.folder`, `ownFolderKey`
  in `runtime.ts`); desktop main caches it with the adopted ids. A child's folder is `host` plus
  the repo id, after desktop main checks the repo against the engine's `repos:state`
  (`browserPlace` in `index.ts`). A desktop on an engine that sends no `folder` keeps the
  project-keyed entry for the project's own browser and refuses a child's.
- **Settings version 2**: `folders` (`{ key, lastUrl, favorites }`) beside version 1's
  `projects`, behind new `folder`, `folderFavorite`, `setFolderLastUrl`, `addFolderFavorite` and
  `removeFolderFavorite`, sharing one implementation with the project methods. One cap of 512
  entries covers both lists, so the favorites budget reserves a last address and a folder key once
  per entry (`BROWSER_SETTINGS_ENTRIES_MAX`, renamed from `…_PROJECTS_MAX`). A project's entry
  moves to its own folder on that folder's first read, only when the folder has none; a child
  never adopts one. Folders are pruned only when no project's own folder contains them, at any
  depth, so a worktree under the root stays; and not at all while any project lacks a folder key.
- **The VS Code extension's streamed browser stays per project.** The extension draws no chips,
  so its engine port refuses a `repo` and keeps the project entries of its own settings file,
  which is now written as version 2.
- **The console** keys stores, sources, handles, events and subscriptions by `(project, repo)`;
  every method takes the repo as an optional last argument, so the project's own folder is the
  omitted repo, and `dispose` clears every repository of the project. `BrowserSource.repo` is
  optional, so the engine's Chrome source is unchanged.
- **Renderer**: `BrowserPanel`, `ConsolePanel`, `ConsoleValueView` and `openConsoleLink` take an
  optional repo; `BrowserPanel` reports its attachment under `browserUnit(projectId, repo)`,
  which is the project id for the project's own folder. Mounting a browser per selected
  repository moved to 3d, which adds selection.

## Where Phase 3b.3's code differs from this plan

- **`devPort` is a field on `Project` and on the folder settings**, read by joining the folder's
  `dev` port row beside its Traffic one (`packages/event-store/src/projects.ts`);
  `setDevPort` and `setFolderDevPort` write it, and `nextFreePort(from)` gives the placeholder.
- **One refusal rule for both roles**: `trafficPortRefusal` became `portRefusal(port, folder,
role)`, so a dev port is refused exactly where a Traffic port would be — another folder's
  port, the pending legacy port, or any change while legacy ownership is unknown. It names the
  project at the holding folder, or the project whose child folder holds it; a port its own
  folder holds in the other role now names its own project too, rather than reading as
  reserved, a case that dev rows first make possible. The refusals reuse
  `DuplicateTrafficPortError` and `ReservedTrafficPortError`; the screen shows its own strings.
- **Traffic's refusal never named a project on screen**, despite what the read said: its error
  carries the holder's id, but nothing maps it to a name, and the panel shows a generic failure.
  The dev port's does, through `devPortRefused` on `run:configure`'s answer, which carries the
  port and the project's name, or no name for a reserved port.
- **`run:configure` takes `commands` and `devPort`, each optional**, so the field saves alone;
  the run state carries `devPort` and `devPortSuggestion` as optional fields, which an older
  desktop drops.
- **`devPortEnv`** (`project-run.ts`) builds both variables once, for the run's env and script
  and for `shellEnv`.
- **A dev port in use stays put** (codex's review): while a run in the folder is live, through
  either project's view of a shared folder, an existing dev port cannot be changed or cleared
  (`runtime.ts` `setDevPort`), so a second project cannot take a number Metro still listens on.
  Setting a first port while running is allowed, since nothing listens on it yet.
- **A refusal carries its reason** — `taken`, `reserved`, `ownership-unknown` or `running` — and
  the panel words each; unknown legacy ownership reuses Traffic's own message.
- **`run:configure` needs at least one field, and saves the port first**: a refused port saves
  nothing from that request, so commands never land beside a refusal (codex's review).
- **The suggestion searches up to 65535** and offers none while legacy ownership is unknown, when
  every save would be refused.
- **The field's saves are guarded** like the command choices: an answer that arrives after the
  panel moved to another project is dropped, an older answer never clears a newer edit, and
  Enter followed by blur sends once. The field is drawn only when the engine's run state carries
  `devPort`, so a newer desktop on an older engine does not offer what it cannot save.
- **One change to Traffic's refusal**: a Traffic port held by a child folder that is not its own
  project now names the parent project, where it read as reserved before (`holdingProject`).
- **Known limit**: a Traffic variable named `PORT` or `RCT_METRO_PORT` is overwritten by a dev
  port once one is set; the Traffic variable holds a URL, so that name is a misconfiguration,
  and refusing the pair would need new Traffic failure text (recorded by the user's decision at
  codex's review).

## Where Phase 3b.2's code differs from this plan

- **A project shell's saved tab is its own shape**, `ProjectShellTab` (`shared/workspace-layout.ts`),
  `TerminalTab` plus `repo?`, used only by the pane's shells, rather than `repo?` on `TerminalTab`
  itself, which the global and conversation panels share and which has no repository to carry.
- **A shell's key stays `shell:<project>:<id>`**: the terminal service keeps shells by project
  and id (`terminal.ts` `byShell`), so the id names the shell, and the repo only decides where
  it opens and its env — unlike a run, whose repo is part of which run it is.
- **A shell names a repository only for a child**: the project's own folder is the omitted repo,
  and a repo that discovery does not list, or the project's own folder named as one, opens no
  shell (`runtime.ts` `shellRoot`, through `repoFolder`). Attaching a child's shell waits for
  discovery (`resolveOpen`) first, as run and Traffic requests do.
- **Labels**: the run slot reads "Run · mobile" and a child's shell "Shell 2 · mobile"; the dock's
  "Terminal" tab is unchanged. Names come from the editor pane's `useProjectRepos`, which loads
  only for an embedded editor, so without it a child's slot keeps the plain label.
- **The repo travels with the shell's ref end to end** (codex's review): the main process's own
  `TerminalRef` (`terminal.ts`) carries it, and `TerminalView` and `terminalRefFrom` keep it
  when they rebuild a shell's ref, while matching output stays by project and shell id
  (`sameTerminal`).
- **The engine keys a window's attachments by `terminalRefKey`** (`server.ts`, `peers.ts`), the
  terminal's identity, rather than the whole ref, so a detach whose ref differs only in a shell's
  `repo` still finds the attachment (codex's review).
- **A saved `repo` that is not a non-empty string is dropped** (`ProjectShellTab`,
  `withoutBadRepo`), not refused: a refused tab would fail the whole restore of open projects,
  which then falls back to nothing open (`open-projects.ts`, codex's review).

## Where Phase 3b.1b-iv's code differs from this plan

- **Where it lives**: `REPOS_CAPABILITY` and `CLIENT_CAPABILITIES` in `apps/engine/src/protocol.ts`;
  `Hello.capabilities` defaults to an empty list, so an older client's hello still parses and is
  then refused — one that sends all seven of today's secret keys; a client older than the
  newest key fails to parse first, as before this unit (C-081); `EngineClient` sends the list in
  every hello; the admission check in `server.ts` treats a missing `repos` like a different
  protocol.
- **Refused with `restartRequired`, not a closed socket**: a client whose socket is closed before
  its welcome retries every 150 ms for as long as the engine runs (`client.ts` connect loop),
  while `restartRequired` is the refusal clients are built to handle.
- **A window refused only for the capability may not shut the engine down** (codex's review): its
  `shutdown` is refused with `engine-current` when its protocol, build and app version all match
  the engine (`server.ts`), so an old Chorus copy or a VS Code window that has not reloaded the
  extension — which uses the desktop's own engine by default (`extension.ts`
  `desktopDataDirectory`) — keeps showing "restart required" and polling, and cannot restart an
  engine in use; the busy check does not count a manual Traffic capture or a global terminal
  command (C-080). A real replacement, whose build differs, still shuts down an idle engine.

## Where Phase 3b.1b-iii's code differs from this plan

- **The check lives on the engine's peer** (`EnginePeer.mayTouchTerminal`,
  `apps/engine/src/peers.ts`) and runs at the top of `invoke` (`server.ts`), the path every
  window request takes — except an answer the engine replays from its cache when a window
  reconnects, which skips `invoke` altogether (C-079 on the board). It covers every `terminal:`
  channel that carries a ref — nine, `clear` and `describe` included — rather than a list of
  seven, so a channel added later is covered too (codex's review).
- **A window may release a terminal it still holds**: detach and ack for the epoch it attached
  (`peer.terminals`) are let through after the project is forgotten, so the main window's
  cleanup is not refused into an unhandled rejection (`TerminalView.tsx` detaches with `void`).
  Nothing else is: no reattach, write or kill. The engine now forgets an attachment only when the
  detach names its epoch, so a late detach of an older epoch no longer drops the current one
  (codex's review).
- **Terminal output**: a detached window receives only its own project's run and shell output;
  the main window receives every project's, as before. Filtered in `EnginePeer.send`.
- **The mixed-build gate moved out** to Phase 3b.1b-iv, below: a desktop's `build` is not its
  own (codex's review).

## Where Phase 3b.1b-ii's code differs from this plan

- **One check per holder answers both questions.** A holder registers a check that returns its
  hold — `proxy`, `run` or `capture` — or nothing once it has gone, rather than a liveness check
  beside a holder kind. `FolderLeases.ownerOf` drops gone holders and reports the strongest hold
  and whether any listener holds; the order lives in the lease, the name in the runtime
  (`namedOwner`).
- **The run's check** probes its process group without marking the run gone, so another
  project's contention never changes the owner's state, and the owner's next Stop finds and
  publishes the exit itself. It also holds while a Restart waits to relaunch. A teardown that
  leaves the group keeps the run on its entry, so the check keeps probing after the entry is
  gone. **Traffic's check** is its entry still listening or binding, `proxy` when it forwards,
  and a close-and-rebind in `configure` keeps the lease rather than giving it back between the
  two sockets (codex's review; the gap dated from 3b.1).
- **The rebind refusal** of 3b.1b-i (`heldElsewhere`) names the owner too.
- **The owner travels as an optional `owner`** on the run's failed state and on the Traffic
  state; an older desktop drops it and shows today's text. Traffic drops it whenever a later
  publish sets another failure.
- **A dropped child** is reached through a `live` dependency of the run and Traffic IPC
  (`ChorusRuntime.unitLive`): its run holds, or its listener is up.
- **Left as it was:** after a Stop the group survived, the box keeps "stop incomplete" when the
  group later exits on its own; the lease frees, but nothing pushes a new state until the next
  action. A failure, named or not, also stays on screen through a source change, as every
  failure did before.
- **Limits, recorded rather than fixed** (codex's review): a lease lives in the engine's memory,
  so an engine that exits idle — five minutes with no window and no work — forgets the lease a
  forgotten project's surviving run kept; and a check that probes by process-group number would
  mistake an unrelated group that later reused the number for the run, holding the folder until
  that group ends or the engine exits. Both need a group that survived SIGKILL. Counting such a
  group as engine work would keep the engine alive, but a busy engine refuses to shut down for
  an update (`server.ts:596`), so one stuck group would block updates.

## Where Phase 3b.1b-i's code differs from this plan

- **"Shared" is decided in the store by path**, which has no filesystem: another project on the
  same host whose canonical key is this folder's parent (`containedByAnother`). A POSIX key is
  split only on `/`, with `/` itself a parent; a Windows key on either separator; the parent
  drops trailing separators, as `canonicalKey` does for a stored root. It also counts
  a project nested directly inside another adopted project as shared, even when the parent is a
  single repository.
- **A parent's child folders follow it.** Forgetting a project also forgets each direct-child
  folder row no standalone project holds, so the last project to let a folder go frees its port;
  relocating a project moves its direct-child rows under the new folder, and copies the ones a
  standalone project still holds (`childFolders`, `RepoSettingsStore.keysOn`, `rootOf`). Which
  children a standalone project holds is read before the project's own row changes, so the
  moving project never counts as one; a child at the destination becomes the project's own
  folder and is left in place. A child's new path is its name joined to the destination in the
  destination's own style, and its key is derived from that path (`keyFor`), so the two cannot
  disagree. Two limits: a case-only rename of a parent does not re-spell its children's rows,
  which matters only to how the stored path is spelled; and the conflict rule below can refuse a
  relocation because of one child's destination.
- **The port stays with the shared folder on relocate.** A reservation belongs to one folder
  (`repo_ports.port` is the primary key), so a shared folder's settings row is copied
  (`RepoSettingsStore.copy`) and its port left where the parent uses it; the relocated project
  is given a fresh port on its next capture. A relocate that keeps the key — a change of case on
  a case-insensitive disk — still uses `move`, which re-spells the row. `copy` and `move` share
  one conflict rule: refused when the destination already holds settings and the source holds
  some; a source holding only a port copies nothing, and an empty source relocates onto a
  folder that has settings — unless another project is already adopted there, which relocate
  refuses before any row changes, or a child row there conflicts.
- **Relocation is refused while a run or a Traffic listener is going** in any of the project's
  repositories, including a bind still in flight and the gap while an idle proxy closes and
  binds again after a port or access change (`ProjectTrafficRegistry.listening`,
  `ProjectRunner.busy`), in every project: "Stop the run and close its editor before moving it"
  (`project.relocateBusy`) — Traffic Stop leaves an idle forwarding proxy up. A single-repo
  project whose open editor keeps one must close it first; before this, relocation only waited
  for open conversations.
- **Traffic writes merge into the folder's row as it is**, read just before the write in
  `configure` and after a bind; all four fields are still written, which no other view can
  interleave with inside one engine.
- **Only another project's proxy blocks a view.** A binding change — port, access or origin —
  from a view with no listener of its own is refused with `owned-elsewhere` while another
  project's Traffic holds the folder (`heldElsewhere`, which ignores a run's lease). Such a view
  never starts its own listener after a save while any other project holds the folder
  (`ownedElsewhere`, a run included); when a shared write stops the owner's config forwarding,
  the owner closes its idle proxy (`refreshSharing`), and a bind that settles after such a write
  re-reads the row and closes the listener it no longer needs. A change to the variable goes
  through.
- **A run-command change** is announced to every open unit the runtime finds showing that folder
  (`unitsSharing`): the project whose own folder it is, and every project that has already
  discovered it as a child (`knownReposOf`). Projects closed during this engine session are
  skipped; one still closed from before a restart may hear one extra announcement, which changes
  nothing on screen. One that opens later reads the row when it does.

## Where Phase 3b.1's code differs from this plan

- **An omitted repo still means the project's own folder, in every project.** Git answers
  `repo-required` in a multi-repo project (3a.1), but the run box and Traffic panel would then
  show "Run is for local projects on macOS and Linux" in TPA, and need new renderer text, for a
  state no one can leave before 3d. So nothing changes for any existing project; a named repo
  resolves through `ProjectRepos.resolveOpen`, and anything else is refused before anything
  runs. In a single-repo project, naming its own folder maps back to it; a multi-repo project's
  discovery lists only its children, so its own folder is reached by omitting the repo.
- **`repo` is accepted only where it is honoured** — every run channel; for Traffic,
  `TrafficPlaced` on attach, start, stop, clear, configure and selectSource, and the request key
  on detail and readBody. Subscriptions remember the repo they were attached with, so detach,
  ack and snapshot take none; snapshot and readBody answer only from a live subscription the
  caller owns, for the same project and repository (codex's review). Pushes go per
  subscription, so they carry no repo; a run push carries one, and the renderer ignores a
  child's until 3d.
- **Settings by folder** are `ProjectStore.folderSettings`, `setFolderRunCommands`,
  `setFolderTrafficConfig` and `nextFolderTrafficPort`, passed through `ProjectService`. A
  project's own Traffic write and a folder's share one validated write (`writeFolderTraffic`).
- **The lease** (`FolderLeases`, `project-repos.ts`) holds a folder for one project; that
  project's run and proxy share it as two holders. It is released by holder rather than by
  folder, so a release works after the project row is gone. A lease is keyed by host and folder
  — the project's own folder by its canonical key, a child by its repository id, the same key —
  so a repository adopted both as its own project and as a child of another is one lease, and
  two remote projects at the same path on different hosts stay independent (codex's review
  caught the missing host, which would have tied them). `owned-elsewhere` joins
  `RunFailure` and `TrafficFailure`, with a string each. The runner takes the lease after
  validation and gives it back wherever a run ends; Traffic takes it before listening and gives
  it back wherever the listener closes.
- **The runtime** gets `ProjectRepos` from the engine (`useRepos`); `server.ts` builds it before
  the run and Traffic IPC. `runProject` and the Traffic deps read a child's root and settings
  from its folder.
- **Also touched:** the terminal service keys run terminals by project and repo (`runKey`); the
  renderer's terminal ref equality compares the repo, and `TerminalView` keeps it when it
  rebuilds the ref it attaches and writes to (`terminalRefFrom`); the quit warning counts a
  project with any running repository (`ProjectRunner.busy`); Traffic's live list is tracked
  per repository and still reports project ids.
- **Moved to Phase 3b.1b** (codex's review): a folder that is both its own project and a child
  of another — forget and relocate, two views of one folder's settings, the lease's lifetime, a
  child that discovery drops, the refusal's wording — and the child-terminal boundaries. Older
  than this phase, on the board: C-074 to C-076.

## Where Phase 3a.2's code differs from this plan

- **The protocol to the VS Code extension is unchanged.** Its `provenance` is a strict object,
  so adding `repo` there would raise the protocol version and disconnect every installed
  extension. The embedded editor's context accepts `WorkbenchProvenance` instead
  (`shared/workbench-ipc.ts`): the protocol's provenance, or a review provenance that also names
  `repo`. `IdeProvenanceShape` (`shared/ipc.ts`) gains an optional `repo`; the extension never
  sends one.
- **The selection chip** uses a new string, `ide.version.reviewInRepo`, with the path relative to
  the repository. A path outside the named repository falls back to today's hint.
- **The address helpers are one pure module**, `renderer/src/workbench/review-address.ts`;
  `review-diff.ts` re-exports `reviewAuthority`. The place is written as the lowercase hex of its
  UTF-8 bytes; the parser refuses odd lengths, invalid UTF-8, an absolute place, a backslash, and
  empty, `.` or `..` segments.
- **Only the channels that honour `repoPath` accept it** (`GitPlaced` in `shared/git-ipc.ts`):
  the active review, file reads, comments, replies, resolves, approval and both diff opens. State,
  requests, review, close, fetch, sync and checkout keep `GitProject` and refuse the field, so a
  place can never be dropped on the way to `switchTo`. On the channels that take it, a non-empty
  `repoPath` wins over `repo`; an empty one is read as omitted. An unknown `repoPath` answers
  `unknown-repo` and never falls back to the project's folder.
- **A place the contract cannot carry is refused** — a child whose relative path is empty, holds a
  `\`, climbs out of the project, as after the project folder became a symlink, or is absolute,
  as when a Windows folder became a junction to another drive (checked before separators are
  converted). Such a child answers `unknown-repo` before any git runs or review state changes.
  The engine's editor schema uses the same check (`isRepoPath`), and both validators refuse a
  drive letter followed by `/` or nothing (`D:/repos`, `d:`), while a folder named `a:tools`
  stays valid.
- **The editor is routed by the request's place, not the held review's.** `openDiff`,
  `openAllDiffs` and the reopen after a checkout send to the freshly resolved project root and
  place, so a project relocated onto its own child checkout no longer reaches the old parent's
  editor.
- **A child repository's diff uses its own host method**, `editor.openRepoReviewDiff`; the
  project's own folder keeps `editor.openReviewDiff`. A desktop from an older build that a busy
  engine still admits refuses the unknown method, instead of dropping `repoPath` and opening the
  parent's file. Desktop refuses either method when it disagrees with the request's `repoPath`.
- **Which review the section shows.** Desktop main records a surface's place before it delivers an
  ordinary diff; when the place changes it sends the editor `null` on the review channel, and the
  editor drops its section and re-reads. The probe that asks the active tab to reopen after a
  checkout never moves the section; the replacement it then requests is an ordinary open and
  may. Each surface keeps its ordinary opens in order: a success drops the opens older than
  itself, a failure drops its own, and the section shows the newest that remains, or the
  project's own folder when none does. So a failure, early or late, never leaves the section on
  a repository whose diff did not open while a newer one did (`workbench-surface.test.ts`,
  "which repository the editor's merge request section follows", covers both settle orders). A
  single-repo project never changes place and gets no reset. A push
  reaches a surface only when its place matches the push's `repoPath`, or, from an engine that
  sends none, when the push is the project's own folder. An empty envelope's `repoPath` is null.
  Recovering a child's section on a recreated surface moved to Phase 3d.
- **Opened-diff events** that arrive before their state wait in the editor's existing queue, and
  are dropped if a different repository's state arrives first. A restored tab joins the section
  only when both sides carry this review's address and name the same file, its old path on the
  left.
- **A child's review paths are always workspace-shaped.** Codex's re-check found that an
  editable comparison's left side (the workspace path, which plan 90 chose so "Open all changes"
  shows no false rename) could equal a read-only file's repository-relative path, so two files
  shared one URI and its cached bytes. Every child side now carries `<root>/<place>/<file>`,
  read-only ones included, and decoding strips exactly that prefix (`repoPrefix`, which collapses
  repeated slashes as joining the workspace path does, so a `//server/share` root still
  matches) and keeps the rest byte for byte, a literal `\` included; a child diff with no
  workspace folder is refused. The project's own folder keeps `718b4db`'s shapes and decoding:
  the selection strips the workspace root before normalising `\` and refuses `..`; a file
  restore only strips the root. Its own form of the collision (a file at `<root>/x` beside one
  named `x`) is older than this phase. The decoder keeps a leading byte order mark
  (`ignoreBOM`), so a folder whose name starts with one stays distinct from its sibling.
- **The chip's command quotes** the folder and the `commit:path` argument, POSIX-style, when a
  shell would split them; the readable part of the hint keeps the plain name. The project's own
  hint, already POSIX syntax, is unchanged. `cmd.exe` and PowerShell quote differently; left as
  is (decided 2026-12-11), since the hint is read by an agent and Claude Code on Windows runs Git
  Bash.
- **Older than this phase, on the board:** C-073, the review diff cache keeping an evicted
  version's file bytes.

## Where Phase 3a.1's code differs from this plan

- **Phase 3a is split** (decided by the user, 2026-12-11): 3a.1 is the Git box, 3a.2 the review
  diffs in the editor, which needs its own read of the editor's review path first. Until 3a.2, a
  child repository's diffs are refused with `editor-root-only`; nothing reaches that path before
  Phase 3d makes chips selectable.
- **Public signatures keep `projectId` first with a trailing optional `repo`**, and request
  objects carry `repo`, so the 96 existing calls in `git-box.test.ts` stand. `activeReview` and
  `closeReview` stay synchronous, resolving through `ProjectRepos.resolve`.
- **Every request resolves once to a place** — the git folder and one key for status, review
  sessions, revisions and the review lock. The folder and the key come from the same discovery
  entry (`projectRoot` on a resolved repo), and the project is read after resolution, so a
  relocate in between cannot pair a new key with an old folder. The project's own folder keeps
  its canonical root, so a single-repo project runs git exactly where it did.
- **A request with no repo that cannot be resolved uses the project's own folder**, as before
  3a.1: a missing folder still reports git's own `not-a-repository`, a closed project still
  answers, and `activeReview` finds a held review even after `ProjectRepos` released the
  project. A multi-repo project answers `repo-required` instead, because its discovery is known.
- **Read tickets are keyed by the request** (`projectId` plus the repo asked for, if any) and
  taken before any await, so a close always cancels a read still waiting on discovery.
- **Failures** `repo-required`, `unknown-repo` and the interim `editor-root-only`, with
  `git.failure.*` strings. `repo-required` says Git per repository is not available yet,
  rather than pointing at chips that cannot be clicked.
- **"Checked out in"** reads only repositories `ProjectRepos` already knows (`knownReposOf`),
  falling back to each project's root, so it never opens another project's discovery; git reads
  run at most eight at a time. It skips the folder itself through any project, keeps one entry
  per folder — preferring the project whose root it is — and names a child repository
  `Project · repo` (`git.cloneInRepo`). A child destination shows as text, not a button, until
  3d can select it.
- **The busy guard** asks the project, every project `projectsContaining` the folder, and every
  local project whose canonical root contains it, so an undiscovered parent still blocks.
- **The review push and `GitClone` carry `repo` and `atRoot`**, both defaulted, so a client
  still talking to an older engine parses its replies. The editor's review state and actions
  leave both out until 3a.2, and a child repository's review push never reaches the project's
  editor.
- **`GitPanel` takes an optional `repo`** and, without one, holds to the repository of the
  first review push it accepts. `GitReview` passes the repo through. `EditorPane` passes none
  until 3d, when it also keys `GitPanel` by project and repo.
- **Not fixed here, older than 3a.1:** the tree lock is keyed by the working folder, not the
  worktree's top level, and an ordinary fetch can write `FETCH_HEAD` while a ref fetch reads it.
  An operation already in flight when a project is relocated or closed finishes on the old
  folder, as before. The first two are on the board as C-071 (the tree lock's key) and C-072
  (the `FETCH_HEAD` race).

## Where Phase 2's code differs from this plan

- **`Project` keeps its five setting fields, and no caller changed.** `ProjectStore` reads them
  through a join onto `repos` and `repo_ports` by the project's `(host, canonical_key)`, and
  every writer — `setRunCommands`, `setTrafficConfig`, legacy adoption — writes the folder's
  row, creating it on first write. The runtime, `ProjectService`, Run and Traffic read
  `project.trafficPort` and the rest exactly as before; the plan's list of call sites to switch
  collapsed into one class.
- **The import runs in `ProjectStore`'s constructor**, once all three folder tables exist, so
  every store — the runtime's and each test's — sees the same data; a database not yet at
  version 28, or missing part of it, skips it. Read-only profiling passes
  `importSettings: false`, so it never writes. The import inserts only missing rows, compares
  every project's stored path, four settings and port NULL-safely, and records
  `repo_settings_import` in the same transaction; a difference throws
  `RepoSettingsImportError` and rolls everything back.
- **`create` reads the project back through the join** on a database at version 28, so a folder
  that already has settings is adopted with them; older databases, which only the upgrade tests
  build, keep the literal.
- **Port rules stay in `ProjectStore`.** `RepoSettingsStore` holds rows (`setTraffic`,
  `setRunCommands`, `setPort`, `holderOf`, `reservedPorts`); the refusals — another folder's
  port, the pending legacy port, unknown ownership — are the existing ones, now asked of
  `repo_ports`. A port held by a folder with no project answers `ReservedTrafficPortError`, and
  so does the folder's own `dev` port asked for as its Traffic port, until Phase 3b gives that
  case its own message. `holderOf` reports the role, `setPort` is one transaction of its own,
  and `setRunCommands` looks the folder up and writes in one transaction. `reservePort` and
  `nextPort` for the `dev` role wait for Phase 3b, which is their first user.
- **Relocate moves the folder's row and ports to the new key and never deletes.** When only one
  side holds settings, the project ends up with them; when both do, it refuses with
  `FolderSettingsConflictError` and keeps both. **Forget deletes them** when no project still
  has that folder, which frees the port as dropping the project row used to. Phase 3 revisits
  both once a folder can be a child of another project.
- **The switch profiler's "no forwarding" check reads the store** (`perf-switch.mjs`), not the
  frozen `projects` columns.
- **Browser settings version 2 moved to Phase 3c** (decided by the user, 2026-12-11). Desktop
  main keys favorites and last URL by project id, and `ListedProject` carries no canonical root
  or folder key to convert with (`shared/ipc.ts:621-677`); in 3c the renderer sends the repo key
  with every attach, so each entry can move when it is first read, instead of a bulk conversion
  that needs a project-to-folder map desktop main does not have.

## Where Phase 1's code differs from this plan

- **The channel is `repos:state`, with the push `repos:changed`**, in its own contract
  (`shared/repos-ipc.ts`, `main/repos-ipc.ts`) the way Run has one — not `project:repos` in
  `shared/ipc.ts`. The engine broadcasts `projects:changed` after every `project:` channel
  (`apps/engine/src/server.ts:491` after this change) and the extension refreshes after every one
  (`apps/extension/src/extension.ts:633`); a different prefix needs no exemption in either.
- **`discoverRepos(root, keyOf)` takes the key function**, not `caseSensitive`, so the workspace
  package does not copy `canonicalKey`; the engine passes `canonicalKey(path,
platformCaseSensitivity())`. It also returns `rootInWorkTree`, which decides whether the root
  is watched: a root inside a work tree can never become multi-repo. And it returns `root`
  (`null` when the folder is missing) and `checkouts` — the verified direct checkouts whatever
  their count — beside `repos`, so a refresh can keep a multi-repo project's shape while listing
  only what is still there.
- **Containment is checked on real paths, before git.** A child counts only when its real path's
  parent is exactly the real root; aliases are de-duplicated before any git call, and git and
  status run at most eight at a time. `readTopLevel` removes only git's line terminator.
- **`Repo` has no `missing` yet.** Nothing can be running in a removed repo until Phase 3b. A
  removed checkout leaves the list and stops resolving at the next scan.
- **Only the IPC answer for a single-repo project is empty.** Discovery returns `[root]`; no chip
  shows, so no status is read. A missing root resolves to nothing.
- **`changed` is `null` when status cannot be read**, rather than zero. Status reads pass
  `--no-optional-locks`, so a background read never contends with git in that checkout.
- **The service asks the runtime whether a project is closed** (`isProjectClosed`, beside
  `openProject`), so a late read after close cannot start discovery again until the project
  really reopens.
- **The watcher is attached before the first scan**, a change during a scan schedules one more,
  and a watcher that failed on a missing root is tried again at the next scan.
- **Listeners get the committed state.** A refresh commits every field at once, only for the
  current entry, and publishes only when the state changed; `ReposIpc` sends that state as is.
- **The hook applies a read's answer only if it is the newest read and no push arrived since it
  was sent.**
- **Remote projects never enter `projectsContaining`.**
- **Chips stay on one line**, scrolling sideways, with long names cut, so the header never grows.
- **Selection persistence moves to Phase 3d**, where chips become selectable; in Phase 1 nothing
  would write it.
- **Both API entries are `waived` in parity**, as the Git box's are, and the chip row is drawn
  only when the embedded editor is (desktop). The extension gets chips in Phase 3b, when run and
  Traffic follow them.
- **A project's discovery is released** on `project:close` and `project:forget`, and on
  `project:relocate` only when the folder actually moved (`root` not `null`), in the engine's
  dispatch beside the other per-channel bookkeeping, so a reopen discovers afresh and the root
  watcher stops. codex traced every close: the last conversation and detached windows both
  reach `project:close`. A peer that disconnects while the engine stays up keeps its projects'
  watchers until they close.

## Decided

2026-12-10, by the user, in conversation:

- A project is **single-repo** or **multi-repo**, found from the folder; nobody declares it.
  Single-repo behaves exactly as Chorus does today.
- A multi-repo project is a folder that is **not** in a git work tree and holds **two or more**
  direct child folders that are checkouts (the TPA folder: web, mobile, online, master BE, …).
  The editor is unchanged: a single-folder workspace on the root, which already shows every
  child.
- **One chip selects the repo for every box** (option A): Git, run terminal, shells, Traffic,
  browser and devtools all follow it. Each box choosing its own repo (option B) was rejected:
  the risk in several repos is acting on the wrong one.
- **Settings belong to the folder**, not the project. MOBILE and TPA both contain `tpa-mobile`
  and see the same run commands, Traffic origin and env var, dev port and favorites. The
  single-repo projects stay as they are and keep their conversations.
- **What binds a port has one owner at a time** (option (b), after the review). A folder's run
  terminal and Traffic proxy belong to the project that started them. Another open project
  containing that folder shows "Running in MOBILE → Open" instead of starting a second copy, as
  the Git box's "Checked out in … → Open" already does. Closing a project stops only what it
  started. Shells and browsers stay per project. Rejected: one shared process watched from both
  projects, which needs owner counting on close and several simultaneous viewers in the
  terminal, browser and Traffic code.
- Two dev servers can run at the same time in one project.
- Agents always start in the project root.
- `tpa-web-private` stays listed; there is no way to hide a repo.
- Worktrees get their own chip, a copy of the main checkout's settings and their own ports.
  The files a worktree needs come from the repo's `.worktreeinclude` (local, never committed);
  missing files are copied, existing ones never overwritten; the install runs once;
  `node_modules` is installed, never symlinked.
- Nothing is moved or deleted to adopt this: the user creates the new folder themselves.
- **Dev ports start at 32000**, and a set dev port reaches the app as both `PORT` and
  `RCT_METRO_PORT` (2026-12-10, closing the first draft's open questions 1 and 2).
- **The worktree install runs just before the worktree's first Start**, only when
  `node_modules` is missing — not on chip selection and not from a separate button
  (2026-12-10, closing open question 3).

## Current / Issue

A project is exactly one folder, and every box resolves its folder from the project id. Read
2026-12-10 at `d592197`:

- `Project.canonicalRoot` (`packages/event-store/src/projects.ts:29`) is the only folder. No
  type models repos; `workspaceFile` exists and is always written `null`
  (`project-service.ts:174, 220, 332`). `canonical_key` is a comparison key, not a path: it
  strips trailing separators and lowercases on macOS and Windows (`projects.ts:159-174`), and
  it is unique only with `host` (`migrations.ts:672`).
- **Git:** every request is `GitProject = { projectId }.strict()` (`shared/git-ipc.ts:3`);
  `GitBoxService.localRoot` returns `project.canonicalRoot` (`git-box.ts:1028-1032`); failed
  `git status` there reports `not-a-repository` (`:115-120`). Review callbacks from the editor
  rebuild their request from `surface.projectId` (`workbench-surface.ts:1990-1992, 2027`), and
  review diffs join the file path to the workspace's first folder (`review-diff.ts:394`).
- **Run:** one run terminal per project, the literal `{ scope: 'project', projectId, id: 'run' }`
  (`terminal.ts:44-48`, `shared/ipc.ts:418`, constructor `project-run.ts:141`), cwd
  `project.canonicalRoot` (`project-run.ts:460`), scripts detected at the root only
  (`run-ipc.ts:109-115`). Attaching a view replaces the previous one: the outbox is cleared and
  the session takes a new epoch (`terminal.ts:415-423`).
- **Shells:** cwd `shellRoot(projectId)` = `canonicalRoot` (`runtime.ts:1346-1351`).
- **Traffic:** one proxy per project (`project-traffic.ts:126`). Settings are columns on the
  `projects` row — `traffic_origin`, `traffic_port`, `traffic_access`, `traffic_env_var`,
  `run_commands` — with a unique index on `traffic_port` (`migrations.ts:542`). Allocation also
  reserves a pending legacy import port and refuses while ownership is unknown
  (`projects.ts:929-975`). A second attach from one document replaces the first subscription
  (`traffic-ipc.ts:225-227`).
- **Browser:** each attach creates a new owner-bound page record (`browser-surface.ts:328-348`),
  scope `{ kind: 'project', projectId }` (`:172-174`); favorites and last URL in
  `<userData>/browser/settings.json` keyed by project id (`browser-settings.ts:111-137`), with a
  second store for the streamed browser (`apps/engine/src/browser-surfaces.ts:157`). One cookie
  partition, `persist:chorus-browser`, for every project (`browser-surface.ts:82`).
- **Devtools:** docked to the native project page (`browser-surface.ts:1046-1100`); the streamed
  browser has none (`apps/engine/src/browser-surfaces.ts:231`).
- **Closing a project** suspends Traffic, stops logcat, suspends the runner, stops terminals,
  disposes Traffic and releases consoles, all by project id (`runtime.ts:3627-3664`).
  `ProjectRunner.dispose` marks its key removed for good (`project-run.ts:378-386`).
- **Agents:** cwd `canonicalRoot` for local projects (`project-service.ts:286-294`); no repo
  roster in the standing instructions (`runtime.ts:5239-5245`); `chorus_project` and
  `chorus_browser` tools are closures over the conversation's project id with no folder
  argument (`project-tools.ts:110-137`, `browser-tools.ts:108-141`; Codex schemas at
  `codex-adapter.ts:188, 270`).
- **No dev port exists.** Chorus sets no `PORT` and no Metro port. The only variable it injects
  is the Traffic redirect (`project-traffic.ts:114-123`).

```mermaid
flowchart LR
  P[Project = one folder, canonicalRoot] --> G[Git box]
  P --> R[Run terminal 'run']
  P --> S[Shells]
  P --> T[Traffic proxy]
  P --> B[Browser and devtools]
  P --> A[Agent cwd and MCP tools]
  TPA[TPA folder, no .git, 4 repos inside] -.-> G2[Git box: not-a-repository]
  TPA -.-> R2[Run at the root: nothing to run]
```

## Proposed

### The rule: single or multi

```
root is inside a git work tree           → single: repos = [root] + worktrees registered under the root
otherwise:
  checkouts = direct children whose `git rev-parse --show-toplevel` is the child itself,
              canonicalised and de-duplicated (a symlinked alias counts once)
  2 or more checkouts                     → multi:  repos = checkouts + worktrees registered under the root
  0 or 1                                  → single: repos = [root]

shape is fixed when the project opens; chips show when repos.length > 1
```

- **A root inside a work tree is never multi**, whether its `.git` is its own or an ancestor's,
  so no project in use today changes shape because something nested has a `.git`.
- **One child checkout is still single**, with the root as its folder — the user's words were
  "more than" one. That project keeps running at the root, and Git keeps saying "not a
  repository".
- **Checkouts are counted, not repositories.** A folder holding `tpa-web` and its sibling
  worktree `tpa-web--x` has two checkouts and is multi.
- **Registered worktrees** come from `git worktree list --porcelain -z` per checkout, keeping
  entries inside the root and dropping `bare` and `prunable` ones. `--git-common-dir` groups a
  linked worktree under its main checkout; it never decides identity. A sibling worktree is in
  scope from the common parent folder and out of scope from the standalone checkout.
- **One level only.** A repo two levels down is not found.
- **Shape is fixed at open.** Discovery re-runs on window focus and on a non-recursive
  `fs.watch` of the root: within a multi-repo project that adds and removes chips. A change
  between single and multi shows "Repos changed — reopen the project to apply" and takes effect
  on reopen, so nothing running ever changes folder under it. A removed checkout's chip stays,
  marked missing, while its run or proxy is still live.

### Identity, access and the repo argument

- **A repo is identified by `(host, canonical_key)`** of its checkout root, computed by the same
  `canonicalKey` projects use. It is matched, never opened: every filesystem and git call uses
  the case-preserved real root that discovery returned.
- **Every request is checked in two steps**: authorise the caller for the project exactly as
  today (adopted project, or a detached window's own project), then resolve `repo` against that
  project's **current** discovered list. A folder known to the database grants nothing on its
  own. The same check applies to handles, pushes and MCP calls.
- **`repo` is required in a multi-repo project** for every box request. Leaving it out is only
  allowed in a single-repo project, where it means the one repo, so older callers keep working.
  A stale selection is refused, never replaced by another repo.
- **Failures** join each contract's existing refusal shape: Git's failure union gains
  `unknown-repo`, `repo-required` and `owned-elsewhere`, with `git.failure.*` strings; Run,
  Traffic and browser refuse the way they already refuse a foreign project.

### Settings belong to the folder

- **Settings** move from the `projects` row to a `repos` table keyed by `(host, canonical_key)`:
  Traffic origin, access, env var and run commands. Ports move to a `repo_ports` table where the
  port itself is the primary key, so a Traffic port and a dev port can never be equal, and a
  folder holds at most one port per role.
- **The copy is an import, not part of migration 28.** Migration 28 only creates tables, so the
  runner can rebuild it if its objects are ever missing. A one-time import then copies each
  project's columns into a row for its root — inserting only rows that do not exist, so it can
  never overwrite a later edit — compares every copied field NULL-safely, and records completion
  in the same transaction. A mismatch rolls the whole import back and fails engine start the way
  a failed migration does, after the backup migrations already take.
- **Readers, writers and the legacy Traffic importer switch together** in Phase 2. The
  `projects` columns stay but are frozen: an older build can still open the database, and any
  setting changed after the upgrade is not visible to it.
- **Browser favorites and last URL** move from project id to folder key, in both browser stores.
- **The selected chip** is the only per-project addition: `selectedRepos[projectId]` in the
  workspace snapshot.

### One owner at a time for what binds a port

- The run terminal and the Traffic proxy are kept per `(project, repo)`, as today's per-project
  maps gain a repo key. Close, suspend and forget keep working by project id, unchanged.
- **A folder lease** is taken when a run starts or a proxy starts listening — not when it starts
  recording, because `prepare()` already forwards — and released when it stops. Another project
  asking for that folder is refused with `owned-elsewhere: { projectId }`, and its box shows
  "Running in MOBILE → Open".
- **Agent reads may cross owners.** `read_terminal` and `read_traffic` in TPA can read
  `tpa-mobile`'s run owned by MOBILE, because TPA contains the folder. Starting and stopping stay
  with the owner.
- **The Git busy guard looks at every project containing the folder.** Checkout and
  fast-forward in `tpa-mobile` are refused while an agent in TPA works, because TPA's agents can
  write anywhere under TPA's root.
- adb reverse is per port and unchanged; the logcat lease is device-wide and keeps one owner,
  now `(project, repo)`.

### Each box

| Box      | Multi-repo behaviour                                                                                                                                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Git      | Today's full box, with the selected repo as its working folder. One active MR review per `(project, repo)`. "Checked out in" returns `(project, repo)`, includes other checkouts in the same project and shows a folder seen through two projects once |
| Run      | One run terminal per repo; all are tabs and the chip brings its repo's tab forward. Scripts are detected in the repo. A folder running elsewhere shows "Running in … → Open"                                                                           |
| Shells   | A new shell opens in the selected repo and remembers it. Shells saved without one stay in the project's own folder                                                                                                                                     |
| Traffic  | One proxy per repo, its own port. The box shows the selected repo; Phase 5 adds **All**                                                                                                                                                                |
| Browser  | One per `(project, repo)`, created the first time its chip is selected, kept hidden after. Favorites and last URL are the folder's. Sign-in is shared, as across projects today                                                                        |
| Devtools | Docked to the selected repo's native page, in that page's own window                                                                                                                                                                                   |
| Editor   | Unchanged. Its terminals take the Traffic redirect and dev port of the deepest checkout containing their cwd, and none at a multi-repo root                                                                                                            |
| Agents   | Start in the root. A multi-repo project's standing instructions list each repo's name and path. Every `chorus_project` and `chorus_browser` tool gains an optional `repo`                                                                              |

Agents get **names and paths, not branches**: a branch named at session start goes stale the
first time anyone switches, and `git -C <repo> branch --show-current` answers it in one call.

### Review diffs carry their repo

A review is opened in the project's editor, whose root is the parent folder, so the repo can
never be inferred from the surface. The review's repo travels with it: in the request from the
box, in the review URI's authority, in every cache key, read, comment, reply, resolve, approval,
revision push, Open all changes and the reopen after checkout. Each file carries both its
git-relative path, for git and GitLab, and its workspace-relative path (`tpa-mobile/src/…`),
for the editor. An open diff keeps its repo when the chip changes. Two repos can both have MR
`!12` and `src/index.ts`; neither can read the other's.

### Worktrees

A worktree is a folder, so it is a repo with its own settings row and its own ports. Its setup
is recorded in `repo_setup`, separate from whether a settings row exists, and runs one folder at
a time:

1. **Settings** are copied from its main checkout's row — run commands, Traffic origin, access
   and env var, favorites — with a **new** Traffic port and a **new** dev port. A last URL on
   `localhost` or `127.0.0.1` gets the worktree's dev port; any other origin is copied as is.
   Settings the worktree already has are kept.
2. **Files** are copied only when the main checkout is a repo of the same project. The set is
   the intersection of two NUL-delimited lists in the main checkout:
   `git ls-files -z --others --ignored --exclude-from=.worktreeinclude` and
   `git ls-files -z --others --ignored --exclude-standard` — listed by the person **and** ignored
   by git. No `.worktreeinclude`, no files. Source and destination are checked to stay inside
   their checkouts, symlinks are skipped, and each file is created exclusively, so an existing
   one is never overwritten.
3. **Install**: when the person presses Start on the worktree for the first time, and it has a
   `package.json` but no `node_modules`, the detected package manager's install runs in the
   worktree's run terminal first, as a one-shot command that leaves the saved run commands
   alone; the run command follows only if it succeeds. Its start and exit are recorded; a
   failure stays visible and is not retried. Selecting the chip installs nothing: a look at a
   worktree's branch should not start a minutes-long install, and the Superpowers worktree skill
   already installs when it creates one — by the first Start that install has finished and this
   step is skipped, instead of racing it in the same folder.

### Dev port (new)

A dev port is a `repo_ports` row with role `dev`. A repo has none until one is set in project
settings; a worktree is allocated one, searching from **32000** — clear of the contract (30000),
the wrapper's web clones (30010–30040), Traffic (30100 and the 1,000 above it) and Metro's 8081.
`repo_ports` keeps it unique whatever the start; another program on the port still fails at
start, as Traffic does today.

When set, the run terminal, the repo's shells and editor terminals in it get **both**
`PORT=<port>` and `RCT_METRO_PORT=<port>`. Each tool reads only its own, so one rule covers web
and mobile without Chorus knowing which a repo is:

- `next dev` declares `.env('PORT')` (Next 16.2.4, `tpa-web-1/node_modules/next/dist/bin/next:130`).
- `expo start` ignores `PORT`; it reads `RCT_METRO_PORT` and otherwise falls back to 8081
  (`@expo/cli` 57.0.35, `build/src/start/resolveOptions.js:160`, `build/src/utils/port.js:179`).

Checked 2026-12-11, at the read of 3b.3: `tpa-online`'s Next 15.5.28 reads `PORT` for `next dev`
(`next/dist/bin/next:92`); and Expo CLI 57.0.35 runs `adb reverse` for the Metro port whenever it
opens the app on Android (`AndroidPlatformManager.openAsync`), so a phone reaches Metro on another
port once Expo has opened the app, but not a dev build opened by hand before that.

The user's `npm` wrapper sets `PORT` from the folder path at `~/bin/tpaDevPort.mjs:98` and checks
for a listener before that. It has to choose the effective port — an existing `PORT` first —
before the check. That change is outside this repo.

### Deliberately not doing

- **No discovery deeper than one level**, and no list of repos typed by hand.
- **No live change of shape.** Single to multi, or back, applies on reopen.
- **Remote (`ssh`) projects stay single-repo.** Discovery runs on local projects only.
- **No change to the editor's workspace**, which already shows every child of the root.
- **No shared processes between projects**, and no terminal, browser page or Traffic stream
  watched from two projects at once.
- **No cookie partition per repo.** Sign-in is shared, as across projects today.
- **No moving conversations** between projects.
- **No creating or removing worktrees from Chorus.** It discovers them and sets them up.
- **No hiding a repo.**
- **No new process on its own.** Discovery and selection start nothing; the worktree install
  runs only as the first step of a Start the person pressed.

## Code Changes

### Phase 1 — discover repos, status chips

`packages/workspace/src/repos.ts` (new):

```ts
export interface Repo {
  readonly id: string
  readonly root: string
  readonly name: string
  readonly worktreeOf: string | null
  readonly missing: boolean
}

export interface DiscoveredRepos {
  readonly shape: 'single' | 'multi'
  readonly repos: readonly Repo[]
}

export declare function discoverRepos(
  root: string,
  caseSensitive: boolean
): Promise<DiscoveredRepos>
```

`id` is `canonicalKey(realRoot, caseSensitive)`; `root` is the real, case-preserved path.
Phase 1 returns no worktrees; Phase 4 fills `worktreeOf`.

`apps/desktop/src/main/project-repos.ts` (new) — `ProjectRepos`, owned by the runtime. It keeps
each open local project's shape from open, refreshes the repo list on demand and on the root
watcher, pushes changes, and is the one place that turns `(projectId, repo?)` into a `Repo`,
`repo-required` or `unknown-repo`. It also answers `projectsContaining(id)` for the busy guard
and agent reads.

Contract, `apps/desktop/src/shared/ipc.ts`:

```ts
'project:repos': {
  request: { projectId: string; refresh?: boolean }
  response: { shape: 'single' | 'multi'; reshaped: boolean; repos: RepoInfo[] }
}
```

`RepoInfo` adds `branch: string | null` and `changed: number`, read with `readStatus`
(`packages/workspace/src/git.ts`). Push `project:reposChanged`. Both go in the typed API
(`create-chorus-api.ts`) and `apps/extension/src/parity.ts`, and both are exempt from the
generic project-change broadcast (`apps/engine/src/server.ts:456`) and the extension's refresh
(`apps/extension/src/extension.ts:633`).

`apps/desktop/src/shared/workspace-layout.ts`: `selectedRepos: z.record(z.string(), z.string())
.default({})` on `WorkspaceSnapshot`, and `selectedRepo: z.string().optional()` on
`ProjectLayoutSlice`, which describes one project. The empty snapshot, the save that lists
fields (`workspace/store.ts:511`), slice and merge (`workspace/layout.ts:188`), detach and
restore all carry it. A selection no longer in the list falls back to the first repo and is
written back.

Renderer: the chip row in `EditorPane.tsx` above the boxes row, drawn only when
`repos.length > 1`, showing name, branch and changed count. **Chips are status only in Phase 1**
— not selectable until every box follows them (Phase 3d).

### Phase 2 — settings belong to the folder

`packages/event-store/src/migrations.ts`, version 28, creates only, so it stays repairable
(`migrations.ts:984-991`):

```ts
{ version: 28, name: 'settings-belong-to-the-folder', up: `
  CREATE TABLE repos (
    host TEXT NOT NULL DEFAULT '',
    canonical_key TEXT NOT NULL,
    canonical_root TEXT NOT NULL,
    traffic_origin TEXT,
    traffic_access TEXT NOT NULL DEFAULT 'lan' CHECK (traffic_access IN ('loopback','lan')),
    traffic_env_var TEXT,
    run_commands TEXT,
    PRIMARY KEY (host, canonical_key)
  );
  CREATE TABLE repo_ports (
    port INTEGER PRIMARY KEY CHECK (port BETWEEN 1 AND 65535),
    host TEXT NOT NULL,
    canonical_key TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('traffic','dev')),
    UNIQUE (host, canonical_key, role)
  );
  CREATE TABLE repo_settings_import (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    completed_at INTEGER NOT NULL
  );` }
```

`packages/event-store/src/repos.ts` (new) — `RepoSettingsStore`:

- `importFromProjects()` — one transaction: return if `repo_settings_import` has its row;
  otherwise `INSERT OR IGNORE` a `repos` row per project and a `traffic` port row per non-null
  `traffic_port`; compare every project's five fields and port with `IS`; throw on any
  difference; insert the completion row. Called at engine start after `migrate()`.
- `get`, `ensure`, `setTrafficConfig`, `setRunCommands`.
- `reservePort(id, role, port)` and `nextPort(id, role, from)` — one rule for allocation and
  manual edits, in one transaction — SQLite's default deferred mode, not an immediate one, as
  codex's review of 3b.3 found: free in `repo_ports`, not the pending legacy port,
  refused while legacy ownership is unknown (`projects.ts:947-966`). A port taken by another
  process still fails at bind, as today.

Switched in the same phase: `runtime.ts:1261-1275` and `:1320-1329`, the traffic and run setters
and `nextTrafficPort` in `projects.ts:880-1007`, and the legacy Traffic importer, which assigns
its port through `reservePort`.

Browser settings version 2 moved to Phase 3c (decided 2026-12-11).

### Phase 3a — Git box

- `shared/git-ipc.ts:3`: `GitProject = z.object({ projectId: z.string().min(1), repo:
z.string().min(1).optional() }).strict()`. Every channel inherits it (`:194` and on).
- `git-box.ts`: `localRoot(projectId)` → `repoRoot(projectId, repo)` through `ProjectRepos`.
  `synced`, `reviews`, `reviewReads`, `reviewRevisions` (`:101-106`) key by `(project, repo)`.
  The review lock `review:${projectId}` (`:319`, `:340`) becomes `review:${projectId}:${repo}`
  for comment, reply, resolve and approve. Root locks are already by path.
- Busy guard (`:627`, `runtime.ts:4411`): every project in `projectsContaining(repo)`.
- "Checked out in" (`:680-687`, `:1046-1059`): walks every repo of every open project, returns
  `{ projectId, repo }`, and `GitPanel.tsx:775` navigates to both.
- Review diffs: moved to Phase 3a.2 below.
- `GitPanel` takes `repo` and remounts on `key={`${projectId}:${repo}`}`.

### Phase 3a.2 — review diffs in the editor carry the repo

Decided 2026-12-11 by the user: **the editor's Merge Request section follows the review whose
diff was last opened in it**; one section per repository was the alternative, rejected as more
editor code for little gain. A single-repo project's editor sees no change: its repository has
an empty place, its URIs keep today's shape, so tabs restored after an update keep working.

- **A repository is named in the editor by its place in the project** — `repoPath`, the path
  from the project's root to the repository (`tpa-mobile`), empty for the project's own folder.
  It is what the editor can know without the engine, it survives a restart, and it carries no
  absolute path. The engine resolves it against the project's current discovery
  (`ProjectRepos.resolvePath`); a path outside that list answers `unknown-repo`. The Git
  requests the editor sends from a review may carry `repoPath` instead of `repo` (`GitPlaced`);
  the rest refuse it. Every schema validates it as relative, without `..` or a drive letter.
- **Each request resolves both folders** — the repository's, for git and GitLab, and the
  project's, for the editor: `hasSurface` and `openReviewDiff` receive the freshly resolved
  project root, so `apps/engine/src/host.ts:147, 183, 313` find the project's editor unchanged.
  The payload gains `repoPath`, omitted for the project's own folder (`WorkbenchReviewDiffInput`,
  `apps/engine/src/editor-protocol.ts`). The interim `editor-root-only` refusal goes.
- **URIs.** A child repository's review authority gains the hex of its place:
  `original-<iid>-<version>-<hex>`; the project's own folder keeps `original-<iid>-<version>`.
  One parser, `parseReviewAuthority` in `renderer/src/workbench/review-address.ts`, accepts both. The
  commit cache and its eviction key by place, merge request and version. Every side of a child
  repository's review, editable or read-only, carries the workspace root, the place and the
  file's path, so one path names one file; the project's own folder keeps today's shape.
- **Callbacks.** The editor's file reads, comments, replies, resolves and reopen-after-checkout
  send the `repoPath` taken from the URI or from the review state (`review-diff.ts:114, 337`,
  `git-review-extension.ts:395, 496, 505-513, 530`), and `workbench-surface.ts:1991, 2027` pass
  it through.
- **Which review the section shows.** Desktop main remembers, per editor surface, the place of
  the last review diff it delivered. `WORKBENCH_REVIEW_STATE` answers that repository's review
  and includes its `repoPath`; `publishWorkbenchReview` forwards only that repository's pushes;
  opening a diff from another repository sends the editor a reset, so the section re-reads.
- **The selection chip.** A review copy's path is relative to the project (`tpa-mobile/src/x.ts`),
  so an agent in the project finds the file, and the hint names the repository:
  `git -C tpa-mobile show <commit>:src/x.ts` (`context.ts:139-149`, `editor-context.ts:214-245`,
  `en.json:480`).
- **Restored tabs** (`git-review-extension.ts:274-307`) strip the workspace root and the place
  before matching a file, and a review-scheme tab matches only the section's repository.

### Phase 3b — run terminal, shells, Traffic, folder lease

Split by the user on 2026-12-11, after a read of `project-run.ts` and `project-traffic.ts`, into
three units. As with 3a, nothing here is reachable for a child repository until Phase 3d makes the
chips selectable, so each unit is checked as "single-repo projects unchanged".

**What the read found.** Run and Traffic cannot be split: a run whose project has a Traffic origin
and env var starts capture itself (`project-run.ts:489`) and puts the proxy's address into the
command (`:504`), so a run per repository needs Traffic per repository in the same unit. Phase 2
gave settings to the folder but left no way to read them by folder: `ProjectStore` joins only on
the project's own folder (`packages/event-store/src/projects.ts:993`), and `RepoSettingsStore`
(`packages/event-store/src/repos.ts`) has setters only. A folder adopted as its own project before
(TPA's mobile, web, online and backend) already has its row from Phase 2's import. Traffic's log
routing matches a terminal by the ref an entry chose as its source (`project-traffic.ts:496-504`),
so a ref that carries the repository is enough there.

#### Phase 3b.1 — folder settings read, run and Traffic per repo, folder lease

- **Settings by folder.** `RepoSettingsStore` gains a read by `(host, key)` returning run
  commands, Traffic origin, access and env var, and the folder's ports; port allocation
  (`ProjectStore.nextTrafficPort`, `projects.ts:945`) works for a folder as well as a project.
  The project's own folder keeps reading through today's join.
- Terminal refs (`terminal.ts:44-50`, `shared/ipc.ts:416`) gain `repo`, and `terminalRefKey`
  (`shared/ipc.ts:438`) includes it. `ProjectRunner.entries`, `suspended`, `removed` and
  `removals` (`project-run.ts:237-244, 270`) key by `(project, repo)`; `runRef(projectId, repo)`
  (`:141`). Suspend and dispose by project id walk that project's repos.
- `project-run.ts:460` cwd and `run-ipc.ts:114` detection use the repo root. `RunProject`
  (`project-run.ts:60`) is read from the folder's row; the request schema of the same name
  (`shared/run-ipc.ts:86`) gains `repo?`. `RunPush` (`shared/run-ipc.ts:113`) carries `repo`.
- Traffic: `ProjectTrafficRegistry.entries` (`project-traffic.ts:126`), `suspended`, the memory
  budgets (`charges`, `projectBytes`, `:140-141`), `logcatOwner` (`:131`) and the deps
  (`config`, `nextPort`, `remember`, `:74-82`) key by `(project, repo)`; `TrafficProject` gains
  `repo?`; pushes and the subscription map (`traffic-ipc.ts:77`) carry it.
- `FolderLeases` in `project-repos.ts`: `acquire(id, projectId)` before a run spawns or a proxy
  listens, `release` on stop, close or forget; a held lease refuses with `owned-elsewhere`.
- The renderer passes no repo yet (`ProjectTerminalPane.tsx:26`, the Traffic panel), as
  `EditorPane` passed none to `GitPanel` in 3a.1.

#### Phase 3b.1b — shared folders and child-terminal boundaries

Added 2026-12-11 from codex's review of 3b.1, to land before 3d makes child repositories
reachable. Read 2026-12-11 against `e5c9ce9`: every item below holds in the source. Split by
the user the same day into three units, with three decisions: **relocate copies** a shared
folder's settings, **the refusal names** the owning project and the action that frees the
folder, and **mixed builds are gated in the engine**.

A folder is _shared_ when it is adopted as its own project and is also a direct child of
another project on the same host, open or closed — discovery lists only direct children, so
the parent is the project whose folder is this one's parent.

##### Phase 3b.1b-i — folder settings

- **Forget** keeps a shared folder's settings row and port reservation (`projects.ts` forget,
  today guarded only by `projectAt`, an exact-folder check; `repos.ts:178`).
- **Relocate copies** a shared folder's settings to the new folder and leaves the parent's copy
  in place, instead of moving them (`projects.ts:770`, `repos.ts:159`).
- **Traffic writes merge into the folder's current row** and persist only the fields asked for,
  rather than the entry's cached four (`project-traffic.ts` `configure`); a binding change —
  port, access, origin — is refused while another project's listener holds the folder; every
  other open view of that folder refreshes its config after a write.
- **A run-command change** is announced to every open view of the folder (`run-ipc.ts`
  `run:configure`), not only the one that made it.

##### Phase 3b.1b-ii — lease and lifecycle

- **The lease checks its holders on contention.** Each holder carries a liveness check — the
  run's process group, the proxy's listener — and a holder that has gone is released before
  another project is refused, which also covers a run that outlived its one probe and exited
  later. A teardown that reports the group `present` keeps the run's lease
  (`project-run.ts` `teardown`).
- **A child that discovery drops** stays reachable for state, Stop and Stop recording while it
  still has a live run or listener (`run-ipc.ts`, `traffic-ipc.ts` `repoOf`); a new start still
  needs fresh discovery.
- **The refusal names the owner** (decided): "Stop its run in _Project_" when a run holds the
  folder, "Close _Project_" when its forwarding proxy does — Traffic Stop leaves a forwarding
  proxy up. The lease returns the holding project and holder kind; the run and Traffic failure
  states carry the project's name; two strings take it as a parameter.

Decided by the user 2026-12-11, after a read against `9fc8ea1`:

- **A capture with no run and no forwarding** gets a third string, "Stop its capture in
  _Project_", since Traffic Stop closes it. When several hold one folder the refusal names the
  forwarding proxy first, then the run, then the capture.
- **An owner whose project is gone** — a forgotten project whose run outlived its teardown —
  is refused with today's unnamed text.
- **A child holder is named by its project only** ("TPA"), not "TPA · tpa-mobile".
- **The three sentences**, shared by the run box and the Traffic panel: "Another project is
  using this folder. Stop its run in {{project}}.", "… Close {{project}}." and "… Stop its
  capture in {{project}}."
- **The dropped-child channels** are run state, Stop and Stop recording, and Traffic attach and
  stop; every start, configure, detect and source change still needs fresh discovery.
- **Most of this is reachable only once 3d lets a child be chosen**: no project names a child
  yet, so the named refusal and the dropped child are verified by unit tests, and the hand check
  is that runs and Traffic behave as before. One path is reachable today: forgetting a project
  whose run outlived its cleanup, then adding the same folder again, gives a new project that is
  refused with today's unnamed text (codex's review).

##### Phase 3b.1b-iii — terminal boundaries

- **Terminal operations are authorized per project.** Attach, write, resize, detach and dispose
  for project and shell refs check the asking window's role, as run and Traffic already do —
  the engine's generic dispatcher drops the sender today (`apps/engine/src/server.ts:133`).
  Terminal output for those refs goes only to windows that may see the project
  (`ipc-handlers.ts:1261`, today every window). A Traffic terminal source must be a terminal of
  the same project.
- **Mixed builds** — moved to Phase 3b.1b-iv on 2026-12-11, below.
- **Terminal lines to Traffic** go to every recording entry that chose that terminal, not the
  first match (`project-traffic.ts:578`).

Decided by the user 2026-12-11, after a read against `9426a5a`:

- **A Traffic terminal source** is a global terminal, or the same project's run or shell
  terminal. Another project's run or shell terminal, and any conversation terminal, is
  refused. Read literally, "a terminal of the same project" would refuse every source offered
  today: the main window's panel lists only the global terminal tabs (`Workspace.tsx:183`),
  and a detached window lists none (`DetachedStage.tsx:95`).
- **The terminal check covers every channel that takes a ref** — the user chose seven; codex's
  review found nine, with `clear` and `describe` — for `project` and `shell` refs, with the
  rule run and Traffic use (`traffic-ipc.ts` `mayInspect`): a detached window only its own
  project, the main window any adopted project. `global` and `session` refs are unchanged.
- **The mixed-build gate moved to its own unit** (Phase 3b.1b-iv, below) after codex's review
  showed the build it compared is not the desktop's own.
- **By hand** only "terminals, runs and Traffic behave as before" can be checked; a second
  project's detached window is covered by unit tests.

##### Phase 3b.1b-iv — mixed builds

Moved out of 3b.1b-iii on 2026-12-11 by the user, after codex's review; it must land before 3d,
the first phase in which a window can name a child repository. Until then no child state exists
for any window to mistake.

- **Why the 3b.1b-iii gate could not work.** A desktop does not advertise its own build: the
  engine client reports the hash of the shared `engine-install.json`, written by whichever copy
  installed last, or, when versions differ, the running engine's own `descriptor.build`
  (`apps/engine/src/client.ts:342`, `apps/desktop/src/main/index.ts:232`). A still-running old
  desktop — the one `app:install` leaves up — therefore matches, and `message.build !==
descriptor.build` almost never holds.
- **The desktop declares what it understands** (decided by the user 2026-12-11, after a read of
  the hello on both sides against `e29d0c2`): every hello carries `capabilities: ['repos']`, a
  constant in `EngineClient` (`apps/engine/src/client.ts`), which the desktop and the VS Code
  extension both bundle, so the running copy owns it rather than the shared install record. A
  new engine treats a hello without `repos` as a mismatch and refuses it with `restartRequired`
  even while busy, the way it already refuses a different protocol (`server.ts:539-553`).
- **What an older engine does with it**: `Hello` is a plain `z.object` (`protocol.ts:73`), so
  an older engine strips the field and admits a new desktop exactly as today, busy admission
  included. The gate protects windows on an engine from this unit on, not one from 3b.1b-i to
  3b.1b-iii: those already push a child's state with no window naming it — a run-command save
  reaches every view of the folder, children included (`run-ipc.ts:112`) — to any window they
  admit (codex's review). Phase 3d checks the running engine before a child can be chosen.
- **Why not a protocol bump**: `PROTOCOL_VERSION` 3 → 4 would also refuse a new desktop while
  the old engine is busy, and agent turns count as busy, so the new app would be locked out
  until every turn and run ended; there is no forced restart (`client.ts` `restartWhenIdle`).
- **The six gating paths codex listed are not needed**: a window that does not understand
  children is never admitted to an engine from this unit on, so none of run, Traffic and Git
  requests naming a repository, child run and Git pushes, child terminal refs, a root capture's
  child source and rows, Git's `elsewhere`, or the editor chosen for a child diff can reach it.
  The hello's `build` keeps meaning the installed engine runtime.
- **Left as it is**: an old copy left open beside the new one is refused and shows "restart
  required" until it is quit or reloaded — quit the old copy before opening the new one, as the
  install message says.

#### Phase 3b.2 — shells

- `ProjectTerminalPane.tsx:26` builds a run ref per repo and labels tabs with the repo.
  A saved project shell (`ProjectShellTab`) gains `repo?`. `shellRoot(projectId, repo)` and `shellEnv(projectId, repo)`
  (`runtime.ts:1476-1486`).

Decided by the user 2026-12-11, after a read against `89ca08d`:

- **A shell saved without a repo stays in the project's own folder**, not the first repo the
  plan first named: since 3b.1 an omitted repo means the project's own folder for run and
  Traffic alike, and the first-repo rule would reopen TPA's existing shells in its first child
  instead of `~/code/tpa`.
- **The shell ref and the saved tab gain `repo?`** (`ipc.ts:425`, `workspace-layout.ts:115`);
  `shellRoot`, `shellEnv` and the Traffic prepare on attach (`runtime.ts:6969`) follow it, as
  run and Traffic did in 3b.1; the pane takes the chosen repo for its run ref and for a new shell.
- **A child's tabs are labelled with its folder name** as discovery reports it (`Repo.name`,
  e.g. "tpa-mobile"), on the run tab and its shells; the project's own folder keeps today's
  labels.
- **Editor terminals moved to their own unit**, 3b.4 below.
- **Nothing is visible before 3d**: no chip can be chosen, so every shell and run stays on the
  project's own folder; unit tests carry it, and the hand check is that shells and runs behave
  as before.

#### Phase 3b.3 — dev port

- `run:configure` gains `devPort: number | null`, set through `ProjectStore.setDevPort` and
  `setFolderDevPort` rather than the `reservePort` first planned, with a field in the run
  settings; `DEFAULT_DEV_PORT = 32_000` sits beside `DEFAULT_TRAFFIC_PORT` (`shared/ipc.ts`); the
  run and shells add `PORT` and `RCT_METRO_PORT` when set, and editor terminals do with 3b.4.
  The folder's `dev` port row (`RepoPortRole`, `repos.ts:9`) already exists from Phase 2.

Decided by the user 2026-12-11, after a read against `d5bb991`:

- **The run and shells get the dev port here; editor terminals get it with 3b.4**: the editor's
  settings carry exactly one variable today (`WorkbenchTerminalEnv`), and 3b.4 replaces that
  mechanism.
- **Set by hand**: a "Dev port" number field in the run settings, saved through `run:configure`
  as `devPort: number | null` (empty means none), with the next free port from 32000 as its
  placeholder; no automatic assignment, which stays with worktrees (Phase 4). A port another
  folder holds, as Traffic or dev, is refused with a message naming that project. (Traffic's
  own refusal does not name one on screen; the read said it did — see "Where Phase 3b.3's code
  differs".)
- **Exported like the Traffic variable**: `PORT` and `RCT_METRO_PORT` reach the run through its
  env and its script's `export` (`project-run.ts` `scriptOf`), so a shell startup file cannot
  override them; shells get both through `shellEnv`.
- **Android is left to Expo**, a known limit: Chorus's own `adb reverse` stays Traffic's, and a
  dev build opened by hand before Expo opens it does not reach Metro on the dev port.
- **The npm wrapper stays a separate change**: `~/agent-home/bin/tpaDevPort.mjs` always sets
  `PORT` to the port it is handed (`:96-99`), so in the TPA web clones a dev port set here takes
  effect under `npm run dev` only once the wrapper prefers an existing `PORT`. That file is not
  in this repo, and the change waits for the user to ask.
- **Visible by hand**: every project's run settings show the field; with 32000 set on MOBILE,
  Metro starts there and a shell has `PORT=32000`.

#### Phase 3b.4 — editor terminals

Split from 3b.2 by the user 2026-12-11; must land before 3d, the first phase in which a child
capture — and so a child's Traffic variable — can exist.

- **Today**: the editor's terminals are processes of the VS Code server, reached through its
  remote authority (`apps/desktop/src/renderer/src/workbench/services.ts:93-106`), and Chorus
  gives them a variable only by writing one into the editor's `terminal.integrated.env.*`
  settings (`terminal-env.ts` `overlayTerminalEnv`), which every editor terminal takes, whatever
  folder it opens in.
- **Starts with a spike** for a launch-time hook that sees a terminal's cwd: overriding the
  editor's terminal launch resolution through `monaco-vscode-api`, or per-folder environment
  collections (which need children to be workspace folders). The env then comes from the
  deepest checkout containing the cwd, replacing the surface-wide setting.
- **Carries the dev port too** (decided at 3b.3's read): editor terminals get `PORT` and
  `RCT_METRO_PORT` from that checkout here, beside its Traffic variable, rather than through
  the one-variable setting 3b.3 found.

The spike, 2026-12-11, read against `0639453` in the installed `@codingame` 33.0.9 packages;
nothing was run:

- **The hook is the terminal profile resolver.** The terminal override registers
  `BrowserTerminalProfileResolverService` under `ITerminalProfileResolverService` in one line
  (`monaco-vscode-terminal-service-override/index.js:148`), the same `SyncDescriptor` form
  `services.ts` already replaces for `IStorageService`. For a server terminal,
  `TerminalProcessManager.createProcess` calls its `resolveShellLaunchConfig` just before
  `backend.createProcess` (`terminalProcessManager.js:294`), with the terminal's `cwd` on the
  launch config.
- **The server builds the env, from the launch config.** `RemoteTerminalBackend.createProcess`
  ignores the env the client resolved and sends `shellLaunchConfig.env` with the
  `terminal.integrated.env.*` settings; `createTerminalEnvironment` merges the launch config's
  env after the settings', so it wins. Client and server are one VS Code build
  (`assertClientMatchesServer`), so the server runs that same function.
- **What a terminal's cwd is.** "Open in Integrated Terminal" passes its folder, a split passes
  its parent's, and a plain new terminal passes none, so the server starts it in
  `terminal.integrated.cwd` when that is set, and otherwise in the project's own folder.
- **Rejected**: per-folder environment collections, which need each child as a workspace
  folder and so change the explorer; and a wrapper shell profile, which replaces the user's
  default profile.

Decided by the user 2026-12-11, after the spike:

- **The hook**: `services.ts` replaces `ITerminalProfileResolverService` with a subclass of
  `BrowserTerminalProfileResolverService` whose `resolveShellLaunchConfig` runs the library's
  own step, then adds the variables of the deepest known folder containing the terminal's
  `cwd`; with no `cwd`, the project's own folder.
- **The variables per folder**: the Traffic variable and `PORT` and `RCT_METRO_PORT`, the set
  `shellEnv` already gives a shell (`runtime.ts:1489`).
- **Each terminal asks at launch** (option B, chosen by the user over a pushed list): the
  resolver sends its cwd through `workbench:terminalEnvAt` (`shared/ipc.ts:1401`); the
  runtime picks the deepest of the project's own folder and the repositories discovery knows
  that contains it, prepares that folder's Traffic, and answers its variables. Restored
  terminals ask once with every saved cwd, before the editor starts. Nothing is kept in the
  editor and nothing is pushed: the push on `WORKBENCH_TERMINAL_ENV_CHANNEL` and the refresh
  path (`refreshTerminalEnv`, `editor.refreshTerminalEnv`) go, and the channel stays for the
  pull. A list would have needed new refreshes for discovery and for a dev port change, since
  main has no path-to-repository lookup (`project-repos.ts` resolves by id). The project's own
  listener still starts when the editor opens, as the Traffic panel says.
- **The settings write goes**: Chorus stops writing a variable into `terminal.integrated.env.*`.
  That write was to the in-memory configuration layer (`entry.ts`, `ConfigurationTarget.MEMORY`),
  so nothing persists to clean up. Restored terminals take their own folder's variables in
  `reviveTerminalEnv`, from the cwd their saved state records, after the values Chorus issued
  before are stripped.
- **Remote projects keep today's rule**: only a project on this machine gets variables
  (`runtime.ts:1467`).
- **A child's listener starts at launch**: an editor terminal opened in a child folder first
  prepares that child's Traffic, as a child's shell does on attach (3b.2), so it gets the
  Traffic address and not only the dev port; `terminalEnvOf` gives nothing for a folder whose
  listener is not running (`project-traffic.ts:137`).
- **Visible by hand before 3d**: in TPA's editor, "Open in Integrated Terminal" on `tpa-mobile`
  gives MOBILE's `PORT` and Traffic address, because that folder's settings are shared with
  MOBILE; a plain new TPA terminal gives TPA's own.
- **Known limits**: a `cd` after launch does not change a terminal's variables, and a terminal
  reattached to a live process keeps the ones it was launched with.

Decided by the user 2026-12-11, after codex's review of the first implementation:

- **Chorus's values win**, at launch and at restore alike, over a value the launch or the saved
  terminal already names. The resolver remembers what it applied to each environment it hands
  out and takes those values back before applying a fresh answer, so a relaunch (which reuses
  that environment) gets a changed or cleared port. There is no strict-env exception: the
  server never receives `strictEnv` for these terminals (`RemoteTerminalBackend`'s launch DTO
  omits it).
- **An older engine is asked the old way once**: the operation is renamed
  `workbench:terminalEnvAt`; on `channel-refused` the desktop sends the old
  `workbench:terminalEnvFor` `{ place, ensure: true }` and gives every terminal its one
  variable. A busy engine of another build admits the desktop when protocol and app version
  match (`apps/engine/src/server.ts`), which a keep-running install leaves equal; a later phase
  removes the fallback.
- **Removal refuses the lookup**: `terminalEnvAt` also checks the terminal service's refusal
  (`shellsRefused`), which `forgetProject` and `disposeProjectTraffic` set before their first
  wait, before preparing, after discovery and after each preparation.
- **Which folder a cwd is in**: a cwd is resolved with `realpath` and matched by path
  component, either separator, under the project's case rule; a cwd outside the project's own
  folder gets nothing. A terminal with no cwd uses `terminal.integrated.cwd` when it is set and
  has no `${…}` variable, relative to the project folder.
- **Bounded asking**: restore asks about each folder once, in batches of
  `TERMINAL_ENV_CWDS_MAX`; every request has a ten-second deadline, after which a launch gets
  nothing and a restore leaves the saved state and the issued record as they were.

Decided by the user 2026-12-11, after codex's second review; where these differ from the
bullets above, these replace them:

- **A record in each terminal's environment (C1)**: Chorus writes `CHORUS_TERMINAL_ENV` into
  every editor terminal it gives variables to — what it applied, and what each of those names
  held before (a value, `null`, or nothing). Launch, relaunch and restore all read it from the
  environment itself: take back what Chorus applied where it is still unchanged, giving back
  the earlier value or its absence, then apply the folder's current values. This replaces the
  per-environment memory, so clearing a port gives back a profile's own value, and a restore
  no longer strips values another terminal was handed. A terminal saved by an earlier build has
  no record and gets that build's issued-value cleanup once; nothing new is issued, and the
  issued record is removed once a restore has read every saved terminal.
- **Older windows are refused at admission (D1)**: clients declare a second capability,
  `terminal-env-at`, and an engine refuses, even while busy, a hello that lacks any of
  `CLIENT_CAPABILITIES` (`apps/engine/src/server.ts`), as 3b.1b-iv did for `repos`. VS Code
  windows on an older extension need a reload. The fallback for a new desktop on an older
  engine stays.
- **Which folder a cwd is in**: a cwd is resolved with `canonicalPath` (`real-path.ts`), which
  resolves the nearest existing ancestor, and matched by the platform's own separator, with a
  root of `/` handled. Windows paths stay a known limit.
- **The cwd the server uses**: `terminal.integrated.cwd` is followed as the server does — any
  non-empty value, untrimmed, with no `ignoreConfigurationCwd` exception, since the remote
  launch DTO does not carry that flag. A failed read of the setting gives the terminal nothing
  rather than the project's variables.
- **The deadline reaches the engine**: `TERMINAL_ENV_DEADLINE_MS` is shared, and the desktop
  passes the remaining time to the engine client's `invoke`, the fallback included, so a
  request abandoned by the editor is not sent later.

Decided by the user 2026-12-11, after codex's third review; these replace the bullets above
where they differ:

- **Restore writes only real values**: a name the record gives back as unset is left out of a
  revived process environment, which `node-pty` would otherwise export as the text `null`.
- **A value from settings counts as the one replaced**: when the launch does not name a
  variable, the record takes its earlier value from `terminal.integrated.env.<os>`, so
  clearing the folder's port gives back the user's own after a restore too.
- **The old issued record goes once nothing needs it**: a workspace with no saved terminals
  counts as cleaned; only a terminal with no record at all gets the old cleanup, and one whose
  record cannot be read is left as it is.
- **The record's name is reserved**: `TRAFFIC_ENV_NAME` refuses `CHORUS_TERMINAL_ENV`, so it
  can be neither saved nor handed out as a Traffic variable.
- **The record survives substitution**: it is stored percent-encoded, so VS Code's `${…}`
  expansion of launch values cannot change it.
- **A cwd is matched physically**: it is resolved with `realpath` first, then `canonicalPath`
  for a path that is not there yet, and compared case-folded without stripping characters.
- **One absolute deadline**: the editor sends its expiry with each request; main caps it at
  ten seconds from receipt and sends nothing once it has passed.
- **Narrower findings from here on are known limits**: any further review finding on a path
  this narrow is recorded here rather than fixed, unless the user asks.

### Phase 3c — browser and devtools

- `RecordScope` (`browser-surface.ts:172-174`) becomes `{ kind: 'project'; projectId; repo }`;
  favorites and last URL go through the folder key and are shared to every record of that
  folder. `BrowserProject` (`shared/browser-ipc.ts:213-220`) gains `repo?`; the web-tab branch
  and browser-id actions are untouched.
- `EditorPane.tsx:880-902` mounts a `BrowserPanel` per `(project, repo)` when that repo is first
  selected; the native view is still created lazily. `DevtoolsPanel` follows its `browserId`.
- Console stores (`browser-console.ts:772`), `preferred` (`:1996-2007`) and the console
  subscription (`shared/console-ipc.ts:166`) key by `(project, repo)`. The streamed browser
  (`apps/engine/src/browser-surfaces.ts:137`) the same; it still has no devtools.
- Browser settings version 2, moved here from Phase 2: `browser-settings.ts` and the streamed
  store (`apps/engine/src/browser-surfaces.ts:157`) add `folders: StoredFolder[]`
  (`{ key, lastUrl, favorites }`) beside version 1's `projects`. An attach names both its
  project and its repo key; when the folder has no entry and the project's own entry exists and
  the repo is the project's root, that entry moves to the folder, once. `webTabs`, favorite ids,
  limits and the atomic write are kept, and the byte budget counts folder keys. A folder is
  pruned only when no project row could contain it — never because a discovery failed. An older
  build reads a version 2 file as corrupt and starts with empty browser settings.

### Phase 3d — agents; chips become selectable

- `runtime.ts:5239-5245`: a multi-repo project adds one standing instruction listing each
  repo's name and path.
- `project-tools.ts`: `read_terminal`, `read_traffic` and `read_request` gain `repo?`;
  `browser-tools.ts`: `read_console` and `run_javascript` gain `repo?`. Both schema forms change
  — Claude's Zod shapes (`adapter-claude/src/project-tool.ts`, `browser-tool.ts`) and Codex's
  JSON (`codex-adapter.ts:188, 270`) — with the reader interfaces, the shared dispatchers
  (`project-tools.ts:140, 207`) and desktop host forwarding (`desktop-host-ports.ts:205`).
- Conversation, participant, planning and read-only checks (`runtime.ts:5350-5379`) run first;
  the repo is resolved after them.
- Omitted `repo`: a single-repo project behaves as today. In a multi-repo project, `read_traffic`
  merges every repo's rows, each carrying `(repo, captureId, requestId)`, sorted and paged once;
  `read_request` without `repo` finds its `captureId` across the project's repos and still
  answers `cleared`; `read_terminal`, `read_console` and `run_javascript` use the only repo with
  a live run or open page, and otherwise refuse with the repo names.
- The chip row becomes selectable once this phase lands: every box now follows it.
- The chips become selectable only when the running engine says it handles children — a
  capability in its welcome, the engine's side of 3b.1b-iv's hello capability — so a new desktop
  on an engine from before 3b.1b-iv keeps every box on the project's own folder (codex's review
  of 3b.1b-iv).
- The capability that 3b.1b-iv's hello carries is raised for this phase, and the engine's check
  covers child shells and saved rosters as well as choosing a chip: a desktop from 3b.1b-iv
  advertises `repos` but strips a shell's `repo` and a saved tab's, so it would reopen a saved
  child shell in the project's folder and drop the repo on its next layout save (codex's review
  of 3b.2).
- A saved child shell survives its parent's relocation: a tab stores the child's absolute id
  (its canonical key), which relocation changes; store the child's place in the project instead
  (the `repoPath` of 3a.2) or rekey saved rosters on relocate (codex's review of 3b.2).
- A child's shell and run slots are labelled without the embedded editor: names come today from
  `useProjectRepos`, which `EditorPane` loads only for an embedded editor (codex's review of
  3b.2).
- The Traffic panel refreshes a text field's draft from incoming state while the person has not
  edited it, and saves on blur only a field that was edited — from this phase a standalone
  project's panel and its parent's child panel can show one folder, and an untouched stale draft
  saved on blur would undo the other's edit (codex's review of 3b.1b-i).
- The run box shows Stop for a live run even where the unit can no longer start one. A child
  discovery dropped answers `run:state` with `available: false`, and the panel draws run controls
  only for an available run (`TrafficPanel.tsx:631`), so a dropped child's live run would show no
  Stop; Stop and its cleanup state follow the process and `cleanupPending` instead (codex's review
  of 3b.1b-ii).
- A recreated editor surface recovers a child repository's Merge Request section, moved here
  from Phase 3a.2 (decided 2026-12-11), because this phase is the first that can open a child
  repository's diff. Destroying a surface forgets its place (`workbench-surface.ts`, `reviewPlaces`),
  so today the recreated surface reads the project's own folder and a restored child review tab
  keeps its bytes but loses its section, comments and selection provenance. The place is
  recovered from a restored review tab or the workspace state, and checked against the
  project's current discovery before the review is read.

### Phase 4 — worktrees

- `discoverRepos` adds registered worktrees (see the rule) and sets `worktreeOf`.
- Migration 29, creates only:

```ts
{ version: 29, name: 'worktrees-are-set-up-once', up: `
  CREATE TABLE repo_setup (
    host TEXT NOT NULL,
    canonical_key TEXT NOT NULL,
    seeded_at INTEGER,
    files_copied_at INTEGER,
    install_started_at INTEGER,
    install_exit INTEGER,
    PRIMARY KEY (host, canonical_key)
  );` }
```

- `project-repos.ts`: `setUpWorktree(main, worktree)`, serialised per folder, does steps 1 and 2
  on first sight and records each one as it finishes.
- `project-run.ts`: `start` on a worktree with no `install_started_at`, a `package.json` and no
  `node_modules` first awaits `runOnce(projectId, repo, command)`, then runs the saved command
  only if the install exited 0; `detectScripts` (`project-scripts.ts:207`) names the manager.
- The chip row shows a worktree under its main checkout.

### Phase 5 — overviews

- Git: a compact list of every repo with branch, ahead/behind and changed files above the box.
  **Fetch all** runs `git:fetch` per repo. **Fast-forward all** runs `git:sync` per repo and skips
  any repo with uncommitted work or a busy agent, never forcing or stashing.
- Traffic **All**: the panel holds one subscription per repo and merges rows with a repo column;
  the inspector opens with the row's `(repo, captureId, requestId)` (`shared/traffic-ipc.ts:81`).

### Phase 6 — project browser tabs, independent of the chip

**Goal (the user, 2026-12-12).** The Browser box and its devtools stop following the repository
chip. The box holds several tabs for the project; focusing a tab moves devtools, the Console and
the agents' Console tools to that tab. Decided with the user: every tab comes back after a
restart with its address and focus; a new tab is an empty page with the address bar focused and
the favorites bar; one favorites list per project, each repository folder's favorites merged
into it once; devtools, the Console box and `read_console` / `run_javascript` follow the focused
tab, and the tools lose their `repo` argument. This supersedes Phase 3c's "browser follows the
chip"; Git, Run, Traffic and shells keep following it.

**Current.** One `BrowserPanel` per `(project, repo)` (`EditorPane.tsx:232–242`
`browserReposOf`, mounted at 1060–1106), only the selected repo's active; `DevtoolsPanel` takes
`browserLinks[browserUnit(id, repoOf(id))]` (1046). Main keys a record's settings by folder
(`browser-surface.ts:180` `ProjectScope`, `:363–372`), favorites and last address live per
folder (`browser-settings.ts` v2 `folders`), Console stores are per `(project, repo)`
(`browser-console.ts:203–218`), and agents pick a unit through `consoleRepo` (`runtime.ts:5646`).
The app's global web tabs already keep tab ids in the layout and each tab's page in main's
settings (`StoredWebTab`, `setWebTabPage`) — the pattern this phase copies.

```mermaid
flowchart LR
  S[Tab strip in the Browser box] -->|focus tab t| L[layout browserTabs p.activeId = t]
  L --> B[BrowserPanel tab t: active]
  B -->|geometry active| M[main: record p,t is focused]
  L --> D[DevtoolsPanel: browserLinks p,t]
  B --> C[ConsolePanel: unit p,t]
  M --> A[agent read_console / run_javascript: focused tab of p]
  X[Repository chip] -. no longer reaches .-> B
```

**Contracts.**

```ts
// shared/browser-ipc.ts — repo replaced by tab
export const BrowserTabId = z.string().regex(/^[A-Za-z0-9-]{1,128}$/)
export const BrowserProject = z
  .object({ projectId: BrowserProjectId, tab: BrowserTabId.optional() })
  .strict()
'browser:closeTab': { request: z.object({ projectId: BrowserProjectId, tab: BrowserTabId }).strict(), response: OK }

// shared/workspace-layout.ts
export const BROWSER_TABS_MAX = 12
export const BrowserTab = z.object({ id: z.string(), title: z.string().max(512).optional() })
export const BrowserTabsState = z.object({
  tabs: z.array(BrowserTab).max(BROWSER_TABS_MAX).default([]),
  activeId: z.string().nullable().default(null),
})
browserTabs: z.record(z.string(), BrowserTabsState).default({}) // WorkspaceSnapshot + slice

// shared/console-ipc.ts — subscribe / clear / evaluate / expand: repo → tab (optional)

// main/browser-settings.ts — file version 3
const StoredProjectTab = z
  .object({ projectId: BrowserProjectId, tab: BrowserTabId, url: StoredUrl.nullable() })
  .strict()
// projectTab(projectId, tab), setProjectTabUrl(projectId, tab, url), removeProjectTab(projectId, tab)
```

**Changes.**

- **6a — main.** `browser-settings.ts` v3: a `projectTabs` table under the shared entry cap; a
  tab's address is written where the folder's last address was (same 1.5 s debounce); the first
  tab a project ever attaches takes its own folder's `lastUrl` and clears it, so an upgrade keeps
  today's page and later new tabs open empty; opening a project gathers the favorites of every
  folder inside its own folder into the own folder's list, up to 48, clearing what moved so it
  happens once; `seedFrom`, `seed` and `seedProject` go (worktrees no longer seed a browser);
  `prune` drops the tabs of a project that is gone. `browser-surface.ts`: `ProjectScope` carries
  `tab` instead of `repo`, `folder` is always the project's own; `attach(owner, projectId, tab?)`;
  the last-address commit calls `setProjectTabUrl`; `focusedTab(projectId)` answers the tab whose
  record last reported `active` in the preferred window; `browser:closeTab` removes the tab's
  saved address. `index.ts` `browserPlace` answers the own folder only.
- **6b — Console and agents.** `browser-console.ts`, `console-ipc.ts`, `console-stream.ts`,
  `ConsolePanel.tsx`, `ConsoleValueView.tsx`: the unit is `(projectId, tab)`. `runtime.ts`: Console
  read and run use `focusedTab(projectId)` and fall back to the newest page; `consoleRepo`,
  `pages` and the `repo` host parameters go. `agent-protocol/browser-tools.ts` drops `repo` from
  `read_console` and `run_javascript`; the engine stops sending it. The `repo-consoles`
  capability stays, so no window needs a forced reload for this.
- **6c — renderer.** `layout.ts`, `store.ts`, `hooks.ts`: `browserTabs` with `openBrowserTab`
  (returns the new id, focuses it), `closeBrowserTab` (focus moves right, else left; closing the
  last tab opens a fresh one), `focusBrowserTab`, `setBrowserTabTitle`; a project with no tabs
  gets one on first show. `EditorPane.tsx`: `browserRepos` / `browserReposOf` go; one
  `BrowserPanel` per tab that has been focused this session (others wait, so a restart does not
  load every page at once); `active` = the project is shown and the tab is focused; devtools take
  `browserLinks[browserUnit(id, activeTab)]`. `BrowserPanel.tsx`: `tab` replaces `repo`; its header
  is the tab strip — a `role="tablist"` of tab titles (live title, else the saved one, else
  "New tab"), a close button per tab and **+** at the end, disabled at 12; a new tab focuses its
  address bar. Strings go in `en.json`.

**Edge cases.** Two windows showing one project each load their own pages, last address wins
(as today). The VS Code streamed browser keeps a single page and no strip. A tab whose page
asked for `target=_blank` still opens an app web tab, as today. Favorites past 48 when gathering
stay in their repository folder, unshown. A project removed while its tabs are open loses them
on the next prune.

**Tests.** Settings v3 (tab address, first-tab seed consumed once, gather once and its cap),
surface (attach by tab, focused tab, close), Console units by tab, runtime agent reads following
the focused tab, `browser-tools` without `repo`, store and layout `browserTabs`, `EditorPane`
(changing the chip leaves the Browser alone, focusing a tab moves devtools, closing tabs), and
`BrowserPanel`'s strip. Existing tests tied to per-repo pages (listed in the investigation:
`browser-surface`, `browser-console`, `browser-settings` folder suite, `console-ipc`,
`EditorPane` "close a repository's browser…", `server.test` console repo cases) are rewritten.

**Order.** 6a, then 6b, then 6c; each ends with its tests passing.

## Final Flow

```mermaid
flowchart TD
  O[Project opens] --> D[discoverRepos]
  D --> Q{root inside a work tree?}
  Q -- Yes --> S1[single: root + its worktrees]
  Q -- No --> C[direct child checkouts]
  C --> N{2 or more?}
  N -- No --> S0[single: root, today's behaviour]
  N -- Yes --> M[multi: checkouts + worktrees]
  S1 --> K{more than one repo?}
  S0 --> K
  M --> K
  K -- No --> U[No chip row: boxes use the one repo]
  K -- Yes --> CH[Chip row: selected repo saved per project]
  U --> RQ[Box request: projectId, repo]
  CH --> RQ
  RQ --> AU{caller may use the project?}
  AU -- No --> X1[refused, as today]
  AU -- Yes --> RV{repo in the project's current list?}
  RV -- No --> X2[unknown-repo or repo-required]
  RV -- Yes --> PT{binds a port?}
  PT -- No --> GO[Git, shells, browser act on the repo root]
  PT -- Yes --> LS{folder lease free or ours?}
  LS -- No --> X3[Running in other project → Open]
  LS -- Yes --> RN[Run or proxy starts, owned by this project]
```

## Testing Strategy

Written with each phase; none run until asked.

- `discoverRepos` on temporary folders: a root in a work tree (its own `.git`, a `.git` file, an
  ancestor's); a root outside one with 0, 1, 2 and 3 child checkouts; a symlinked alias; a
  case-only alias on a case-insensitive volume; a non-checkout child; a checkout plus its
  sibling worktree; nested, bare and prunable worktrees.
- `ProjectRepos`: `repo-required` in multi, omission in single, `unknown-repo` for a key from
  another project, a stale selection refused, a shape change reported and not applied.
- `importFromProjects`: equal rows for every project, idempotent on a second run, never
  overwriting an edited row, rolled back on a forced mismatch; migration 28 rebuilt when its
  tables are dropped.
- `reservePort`: a dev port equal to a Traffic port refused, the pending legacy port refused,
  unknown ownership refused.
- `browser-settings.ts`: version 1 converts with web tabs and favorite ids intact, closed
  projects included, nothing pruned on a discovery failure.
- `FolderLeases`: a second project refused with `owned-elsewhere`; closing the owner releases;
  closing the other project does not stop the owner's run.
- Worktree install: runs before the first Start only when `node_modules` is missing; skipped
  when present; never on selection; a failed install stops the run and is not retried.
- Dev port: allocation starts at 32000; the env carries both `PORT` and `RCT_METRO_PORT`.
- Git: two repos with the same MR iid and path stay separate in URIs, caches and comments; an
  open diff keeps its repo after a chip switch; the busy guard sees an agent in a containing
  project.
- MCP tools: both schema forms; `repo` omitted in single and multi; a cross-owner read;
  `read_request` answering `cleared`.
- E2E driver in `apps/desktop/e2e/`: a seeded multi-repo project, chips switch the Git box and
  run terminal, and a single-repo project shows no chip row.

## Verification (when asked)

`app:install`, then: open a single-repo project — no chip row, everything as before; open the
TPA folder — one chip per repo, Git and run follow the chip; run web and mobile together;
Traffic per repo; start `tpa-mobile` in MOBILE and see "Running in MOBILE → Open" in TPA; a
worktree gets its chip and `.env`, installs on its first Start, and runs web on a 32000-range
port and Metro on its own.

## Corrections from review

Every blocker below was read in the source by claude before this revision.

| Finding                                                                                            | Correction                                                                                                                                        |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| An omitted `repo` defaulted to the first child, so an old caller could act in a child              | `repo` required in multi; omission only in single; stale selections refused; chips status-only until every box follows; shape fixed at open       |
| `canonical_key` was treated as a path, and a known folder as permission                            | Identity `(host, canonical_key)`, filesystem by the real root; authorise the project, then resolve the repo in its current list                   |
| Closing MOBILE would stop TPA's run; `dispose` marks a key removed for good                        | Option (b): one owner per port-binding folder, a folder lease, close and forget unchanged by project id                                           |
| A terminal, page or Traffic stream cannot be shared by two views                                   | Option (b): nothing is shared; the other project shows "Running in … → Open"                                                                      |
| A child-repo review could read or comment on the wrong file                                        | The repo travels in requests, URIs, caches and every review action; files carry git- and workspace-relative paths                                 |
| Migration 28 could not verify its copy, and its `INSERT … SELECT` made it unrepairable             | Migration creates only; a transactional, insert-only import with a NULL-safe comparison; readers, writers and the legacy importer switch together |
| Two unique indexes allowed a dev port equal to a Traffic port, and ignored the pending legacy port | `repo_ports` keyed by port, one `reservePort` rule for allocation and manual edits                                                                |
| Discovery could count a worktree as a second repo; a `.git` file is ambiguous                      | Count direct checkouts by `--show-toplevel`; worktrees from `worktree list --porcelain -z`; common dir only groups                                |
| Worktree setup keyed on "no row", copied every listed file, and had no install path                | `repo_setup`, serialised per folder, listed ∩ ignored, exclusive creates, `runOnce`                                                               |
| Browser settings v2 could drop web tabs or favorites; two stores                                   | Decode both versions, convert through every project row, keep web tabs and ids, migrate both stores                                               |
| Selection persistence and parity were one field                                                    | Snapshot map plus one field per slice, every save and restore path, typed API, parity and broadcast exemptions                                    |
| Busy guard and "Checked out in" were by project                                                    | Every containing project; results and navigation by `(project, repo)`                                                                             |
| Terminal routing and editor env lacked a repo and a cwd                                            | Repo in refs and `terminalRefKey`; a launch-time cwd hook; listening distinct from recording; a dev-port setting                                  |
| MCP selector and **All** had no end-to-end contract                                                | Both schema forms, dispatchers and host forwarding; checks before resolution; rows keyed `(repo, captureId, requestId)`                           |
| Citations                                                                                          | `runRef` at `project-run.ts:141`; Codex schemas at `codex-adapter.ts:188, 270`; the wrapper at line 98; the editor is single-folder               |

## Open questions

None. The first draft's three — the dev port range, Metro's port variable and when the worktree
install runs — were settled 2026-12-10; see Decided.
