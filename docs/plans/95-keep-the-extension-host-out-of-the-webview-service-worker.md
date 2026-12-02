# Keep the extension host out of the webview service worker's scope

## Status

| Unit                                                       | Result                                                                                          |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Build — worker host iframe and workers outside `assets/`   | Verified: `out/renderer/workers/` holds the iframe and every worker; webview files stay         |
| `security.ts` — framing rule follows the iframe's new path | Implemented; the worker host started in `workers/`; unit tests not run                          |
| Reproduction — Excalidraw activates after a reload         | PASS: service worker scope `assets/` registered, reload, activated in 1.8 s (was: fail at 31 s) |

## Current / Issue

`.excalidraw` files open blank. Excalidraw is browser-only, so it runs in the web-worker
extension host (`93ef267`), which fetches the extension's `dist/extension.js` from the REH.

Captured on 2026-11-24 with the production build (`out/`) on a copy of the app data:

- The original exception is `Error: ` (empty message) at
  `ExtHostExtensionService._loadCommonJSModule` — `extensionHost.worker-*.js:82868`,
  `if (response.status !== 200) throw new Error(response.statusText)`.
- On a fresh start the same request returned `200 OK` in 1 ms. It fails about 30 seconds
  after a **reload**, once a webview has registered `service-worker-*.js`.

VS Code's webview service worker (`service-worker-*.js`) is registered by every webview's
`index.html` with no `scope`, so its scope is its own folder. Vite emits the webview
documents, that service worker, `webWorkerExtensionHostIframe-*.html` and
`extensionHost.worker-*.js` all into `out/renderer/assets/`. A worker host started after
any webview opened is therefore controlled by the webview's service worker. Its fetch
handler routes requests to `remoteAuthority` — the REH — through `processResourceRequest`,
accepts a `worker` client with no webview id (VS Code #244143), waits for a webview parent
that never answers, and after `resolveTimeout = 30_000` returns
`new Response('Request Timeout', { status: 408 })`, whose `statusText` is empty.

It "worked before" because the fix was tried on a fresh start, before any webview existed.
VS Code itself keeps `webview/browser/pre/` and `extensions/worker/` in separate folders,
and so does `pnpm dev`, which is why dev never shows it.

```mermaid
flowchart LR
  W[Any webview opens] --> R[index.html registers service-worker, scope assets/]
  R --> L[Reload or extension restart]
  L --> H[Worker host iframe + worker in assets/ → controlled]
  H --> F[fetch REH extension.js → SW waits 30s → 408, empty statusText]
  F --> X[Activating extension failed: Error.]
```

## Proposed

Emit the web-worker extension host's iframe and the renderer's worker scripts into
`out/renderer/workers/`, outside the service worker's scope, and move the one framing
rule that names the iframe's path. Webviews, their service worker and every CSP stay as
they are.

### Deliberately not doing

- **No patch to the service worker.** Passing worker requests through would change how
  webviews' own workers load resources.
- **No narrower registration scope.** That needs a patched `index.html`, a dependency file.
- **No CSP widening.** `worker-src 'self'` already covers any path in the bundle.

## Code Changes

- `apps/desktop/electron.vite.config.ts` — renderer build: worker entry and chunk names
  under `workers/`, and the `webWorkerExtensionHostIframe` asset under `workers/`.
- `apps/desktop/src/main/security.ts` — `isWebviewDocument` matches the iframe at its new
  path; the webview documents' match is unchanged.
- `apps/desktop/src/main/security.test.ts` — the path shapes it asserts.

## Final Flow

```mermaid
flowchart LR
  W[Webview opens] --> R[service-worker, scope assets/]
  L[Reload] --> H[Worker host in workers/ → not controlled]
  H --> F[fetch REH extension.js → 200]
  F --> A[Excalidraw activates]
```
