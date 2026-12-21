# Split HomekitService.onStart into focused steps

## Why

`HomekitService.onStart()` is a ~110-line method that combines lazy `hap-nodejs`
loading, HAP storage setup, catalog restore, bridge creation, accessory-source
startup, fallback-timer arming, and summary logging. The sequence is
order-sensitive but hard to follow, so a change to one concern risks disturbing
the others.

## What Changes

- Extract four private helpers in `packages/core/src/services/homekit-service.ts`:
  `loadHapModules()`, `prepareBridge(persistPath, username, modules)`,
  `startAccessorySources()`, and `armReadyFallback()`.
- Reduce `onStart()` to a short orchestration that resets the run flags and phase
  signals, calls those steps in the existing order, and logs the prepared message.
- Move the existing logic verbatim: lazy crypto polyfill before `hap-nodejs`,
  load-failure error log and early return, storage path, catalog load, startup
  diagnostics, `Bridge` creation, `disableUnusedIDPurge()`, publish target,
  catalog source start, and the unref'd fallback timer with its warning/info
  branch.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `homekit`: adds a startup-orchestration decomposition requirement; no
  behavioural, option, route, catalog, or publication-gate changes.

## Impact

- `ts-ha` workspace, `packages/core/src/services/homekit-service.ts` only.
- No changes to `HomekitServiceOptions`, `GET /api/homekit/status`, the accessory
  catalog, `HomekitStatus`, routes, publication gates, package dependencies, or
  `@ts-ha/shared` contracts.
- Existing HomeKit tests and the workspace typecheck, lint/guards, and test gates
  are expected to pass unchanged.
