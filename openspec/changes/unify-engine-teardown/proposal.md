## Why

`createEngine()` carries two copies of the same ordered teardown: the `start()`
failure path at `packages/core/src/engine.ts:699-738` and `stop()` at 764-780.
The rollback copy is also weaker: each step is wrapped in a bare `try`/`catch` that
swallows failures, while `stop()` routes every step through `safe()` and logs
`"Shutdown step failed"`. A step added, removed, or reordered in one copy silently
drifts from the other, and a failing rollback step leaves no diagnostic. One shared
sequence with per-step labels makes startup rollback and graceful shutdown symmetric
and gives every step the same isolation.

## What Changes

- Declare one ordered teardown list in `createEngine()` with a label per step:
  `stop-automations`, `stop-cron`, `stop-energy-aggregator`, `stop-device-sources`,
  `stop-service-plugins`, `save-device-registry`, `stop-device-registry`,
  `save-state`, `save-device-state`, `disconnect-mqtt`, `stop-http`.
- Hoist `safe()` from inside `stop()` to the `createEngine()` closure. It stays the
  only wrapper, keeps the `{ err, step: label }` fields and the
  `"Shutdown step failed"` message, and returns normally after logging.
- Add one runner that iterates the list and skips the three graceful-only
  persistence steps when it is called for startup rollback.
- Call the runner from the `start()` `catch` block with persistence skipped, then
  clear both started flags, emit readiness, and re-throw the original error.
- Call the runner from `stop()` after the existing `unmark-http-started` step, and
  keep the `started = false` reset in `finally`.
- Leave `httpServer?.setEngineStarted(false)`, the readiness emissions, the
  successful startup path, `EngineOptions`, the returned `Engine` shape, and every
  existing operator-facing log message in place.
- Add engine test cases for a failing rollback step, skipped rollback persistence,
  and flush-before-disconnect ordering. Existing `engine.test.ts` cases stay
  unmodified.

## Capabilities

### Modified Capabilities

- `engine`: the Startup Sequence requirement now states that rollback runs the same
  ordered teardown as shutdown, with graceful-only persistence skipped and every
  step isolated and logged on failure. The Shutdown Sequence requirement now names
  the energy-aggregator and device-state-flush steps already present in code,
  records that the step list is declared once, and keeps the existing order,
  isolation, `started` reset, and idempotency rules.

## Impact

- Repo: `ts-ha`.
- Code: `packages/core/src/engine.ts` only. No new module, import, export, or
  dependency.
- Tests: `packages/core/tests/engine.test.ts` gains new cases; the existing
  rollback, restart-after-rollback, teardown-isolation, device-source rollback, and
  readiness cases stay unchanged and keep passing.
- Release: a patch Changeset for `@ts-ha/core`.
- Docs: none. Operators see the same `"Shutdown step failed"` record from `stop()`;
  the only new records are the same message and fields emitted when a rollback step
  fails, which the request specifies.
- APIs/contracts/data: no public API or `@ts-ha/shared` contract change, no
  `scripts/contract-inventory.json` entry, no dependency-direction edge, and no data
  migration. `EngineOptions` and the `Engine` interface are untouched.

## Non-Goals

- Reordering startup, adding lifecycle phases, or changing service and device-source
  interfaces.
- Changing what is persisted during graceful shutdown or rollback.
- Refactoring unrelated wiring inside `createEngine()`.
