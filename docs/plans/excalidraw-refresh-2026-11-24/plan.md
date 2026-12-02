# Excalidraw refreshes when an agent edits its open file

## Status

| Unit                                      | Result                                         |
| ----------------------------------------- | ---------------------------------------------- |
| Source patch                              | Production build passed; runtime unverified    |
| Repeatable preparation and VSIX packaging | Passed on 2026-11-25; VSIX produced            |
| Source review                             | Read-only review; findings addressed in source |
| Installation                              | Installed in Chorus on 2026-11-25; pinned VSIX |
| Activation and runtime verification       | Extension-host restart pending; not tested     |

## Problem and evidence

Excalidraw 3.9.0 reads a drawing when its custom document opens and embeds that
snapshot in the webview. It has no file watcher or scene replacement message.
An agent's edits therefore appear only after the person closes and reopens the
drawing. The extension's source map and upstream `src/document.ts`,
`src/editor.ts`, `webview/src/main.tsx` and `webview/src/App.tsx` show this path.

The installed extension is third-party code, outside this repository. Maintain a
source patch against upstream commit
`84b91041e99223369853ed913fc11d9661b8684f` (version 3.9.0), rather than changing its
installed files. A preparation script creates a separate checkout at that
revision and applies the patch. Packaging reuses the repository's VSIX ZIP writer
after the extension is built explicitly. Neither command edits the running app's
profile, registry or extension installation.

## Behavior

Watch saved JSON drawings (`.excalidraw` and `.excalidraw.json`) through the VS Code
file-system API. Watch both updates and creates so replacing a file atomically
also refreshes it. Compare bytes against the last accepted disk contents to
ignore the editor's own saves and duplicate notifications. Missing or invalid
files preserve the current drawing.

A clean canvas loads the new scene automatically in the same tab. Preserve zoom,
scroll position, theme and library. Replacing the Excalidraw component clears the
old scene's undo history so undo cannot restore the discarded drawing.

When there are unsaved drawing edits, offer **Reload from disk** or **Keep
drawing**. Keeping the drawing leaves the file on disk alone. A subsequent save
must confirm before overwriting a newer file. Dismissing either prompt preserves
both copies.

Wait for the refresh prompt outside the save/revert queue. After a decision,
revalidate the file and drawing revision inside that queue. A notification left
unanswered must not prevent Save. Immediate dirty detection uses element versions,
references, export settings and image references; full serialization happens only
on the existing 250 ms delay or an explicit save/backup flush.

VS Code's custom-document API has no event for clearing the workbench's dirty
marker after an extension initiates a reload. After choosing **Reload from
disk**, the tab may therefore keep its unsaved marker until the next Save. That
Save detects identical contents and clears the marker without rewriting the
file. Do not invoke the workbench's active-editor revert command: it ignores
resource arguments and could discard a different drawing's edits.

The webview reports dirty state immediately, before its 250 ms serialization
delay. Scene messages carry an epoch and edit revision. Recheck both before
replacing a scene, including after asynchronous parsing, so an edit made while a
reload or prompt is pending wins. Cancel delayed messages from discarded scenes.
Flush the latest canvas contents before a save or backup. A successful save marks
only the revision it wrote as clean.

## Files and implementation

`patches/excalidraw-editor-3.9.0-refresh.patch` owns the third-party changes:
document watching, the reload/save conflict protocol, the editor message bridge,
and the JSON canvas's dirty tracking and scene replacement. New dialogs use VS
Code's localization API. The patch carries its English localization bundle and
the corresponding minimum VS Code version.

`scripts/excalidraw-refresh.mjs` prepares a fresh pinned checkout or packages its
already built output. It refuses to replace an existing checkout or archive.
The extension keeps its identifier and version; disable automatic updates for
this local patched installation so a gallery update cannot replace it silently.

PNG/SVG editing, Chorus's editor services, CSP, dependency patches, the earlier
worker-scope fix and the running installation are outside this change. There are
no new dependencies and no new code comments.

## Verification, when requested

Build the prepared extension and package its VSIX. Install it through the
workbench's **Install from VSIX** command, then restart extensions. Confirm that
an external edit refreshes a clean canvas without moving the camera, and an
atomic file replacement behaves the same way. Own saves must not reload it.

With unsaved edits, verify both prompt choices and dismissal. Edit again while
parsing or while a prompt is open; newer edits must survive. Saving after **Keep
drawing** must require overwrite confirmation. Invalid JSON, deletion, restored
backups, a file outside the workspace, background tabs and rapid consecutive
writes must not discard unsaved content. Confirm that PNG/SVG behavior is
unchanged. None of these checks is authorized by implementation alone.

## Build commands

```sh
node scripts/excalidraw-refresh.mjs prepare
npm --prefix .workbench-cache/excalidraw-refresh-3.9.0 ci --ignore-scripts
npm --prefix .workbench-cache/excalidraw-refresh-3.9.0/webview ci
npm --prefix .workbench-cache/excalidraw-refresh-3.9.0 run package
node scripts/excalidraw-refresh.mjs package
```

The output is
`.workbench-cache/pomdtr.excalidraw-editor-3.9.0-chorus-refresh.vsix`. Install it
through the workbench and disable automatic updates for Excalidraw. The script
also accepts an explicit source directory and, for `package`, an explicit output
path. Preparation, dependency installation, the production build and packaging
ran on 2026-11-25.

## Build result — 2026-11-25

The production package command exited successfully. Vite built the canvas and
Webpack compiled the extension. The packaging helper produced a VSIX with 129
entries and a size of 2,814,180 bytes. Its manifest identifies
`pomdtr.excalidraw-editor` 3.9.0 with `chorusExternalRefresh: 1`.

The first compilation exposed two type issues in the source patch. Imported
scene elements have a broader type than the live canvas's ordered elements, so
`CanvasChanges` now derives its input from `serializeAsJSON`. The mutually
referencing `save` and `saveAs` methods now declare `Promise<void>` explicitly.
Both corrections are included in the maintained patch and the built artifact.

SHA-256: `7622aa7e780b8a0dbad05925d15ac73855ea080374d52c2670c158a3dfb8ffd9`.

No tests, installation, app launch or runtime capture were run. The build does
not establish that live refresh or conflict handling works in Chorus.

## Installation result — 2026-11-25

Installed the built VSIX through the existing production REH's one-shot installer
with `--force --do-not-sync`. The command used Chorus's current server data,
extensions and user-data directories and exited successfully. It did not start
another server or restart the running extension hosts.

The installed manifest contains `chorusExternalRefresh: 1`. Its extension script
matches the script in the built VSIX byte for byte (SHA-256
`7bf96152a10f8d2c27c387e68e9bea3d28e5cb4e879d6a514f4d5cb0b0ce3f0d`). The REH
registry records `source: vsix`, `pinned: true` and `isMachineScoped: true`. There
is no Excalidraw record in the browser gallery extension registry.

Restart Extensions in the workbench to load the patched code into existing
sessions. No drawing was opened, edited or used for a runtime check during
installation; live refresh and unsaved-edit protection remain unverified.
