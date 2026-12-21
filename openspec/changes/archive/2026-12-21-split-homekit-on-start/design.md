# Design — split-homekit-on-start

## Context

`HomekitService.onStart()` in `packages/core/src/services/homekit-service.ts` is
~110 lines and prepares the HomeKit bridge without publishing it. Its ordering is
behaviourally significant: lazy HAP module loading runs first (crypto polyfill
before `hap-nodejs`), then run flags and phase signals are reset, then HAP storage
is configured, the accessory catalog is loaded, startup diagnostics run, the
`Bridge` is constructed and configured, the catalog source is built and started,
the fallback timer is armed, and the prepared log is emitted. Existing tests
assert diagnostics, purge disabling, catalog restore, fallback timing, and log
messages.

## Decisions

### D1 — Four private helpers, verbatim extraction

`onStart()` delegates to `loadHapModules()`,
`prepareBridge(persistPath, username, modules)`, `startAccessorySources()`, and
`armReadyFallback()`. Logic is moved as-is; no messages, fields, gates, or
ordering change. Rejected: leaving the body inline (the readability problem
persists) and rewriting helpers or timing (out of scope and risky for pairing
behaviour).

### D2 — Loading helper returns modules or `null`

`loadHapModules()` imports `./homekit-crypto-polyfill.js` first, then dynamically
imports `hap-nodejs` inside a try/catch. On failure it logs the existing error
with `{ err }` and returns `null`; `onStart()` returns early. Rejected: throwing
from the helper or logging in `onStart()` — that would alter the existing
control-flow shape and duplicate the failure handler.

### D3 — `prepareBridge` owns option defaults and returns bridge name/port

`prepareBridge(persistPath, username, modules)` resolves `bridgeName`
(`"TS-Home-Automation"`) and `port` (`47128`) from `this.options`, configures HAP
storage before creating the bridge, loads the catalog and snapshots restored ids,
runs diagnostics before constructing the bridge, creates the `Bridge` with
`bridgeUuidSeed(username)`, calls `disableUnusedIDPurge()`, and sets
`publishTarget = { username, port }`. It returns `{ bridgeName, port }` so the
final prepared log keeps its existing fields without resolving the defaults
twice. Rejected: widening the signature to take `bridgeName`/`port`; the agreed
signature is `(persistPath, username, modules)`.

### D4 — Existing helpers are reused

`startAccessorySources()` calls the existing `buildCatalogSource()` and
`createSink()`. `armReadyFallback()` keeps the timer body, the warn/info branch on
`deviceSourcesStarted`, and `unref?.()`. `logStartupDiagnostics()`, catalog
loading, and `onEngineReady()`/`onStop()` are untouched. Rejected: extracting or
rewriting diagnostics, stop, or timer callback logic (out of scope).

### D5 — Run flags and phase signals stay in `onStart()`

Clearing `stopping`, `published`, and `publishTask`, capturing
`ctx.deviceSourcesStarted`, and creating the `stopSignal` remain in `onStart()`
between module loading and bridge preparation, preserving the existing failure
path (a failed module load does not reset flags).

## Contract changes

None. `HomekitServiceOptions`, `HOMEKIT_SERVICE_KEY`, `HomekitStatus`, routes,
the accessory catalog, and publication gates are unchanged. No shared contract or
route changes; no Changeset is required for this internal-only refactor.

## Risks

- Ordering drift while moving code could change timing or logs. Mitigation:
  preserve the verbatim blocks and run the existing diagnostics, purge, catalog,
  fallback, and publication tests.
- The structural acceptance target (`onStart()` under ~40 lines) is verified by
  review rather than a runtime test; the existing behavioural tests remain the
  regression guard.
