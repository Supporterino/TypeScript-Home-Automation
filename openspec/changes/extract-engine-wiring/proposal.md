## Why

`createEngine()` in `packages/core/src/engine.ts` is one ~570-line function that
interleaves config/logging, readiness/teardown, and the construction of every
service, device source, manager, and the HTTP server. The construction comments hide
the lifecycle, and changing one component means editing the middle of a very long
function. Extracting the construction into a dedicated wiring builder keeps
`engine.ts` focused on config, logging, readiness, teardown, and the `Engine`
facade while preserving construction order, child-logger bindings, log messages,
and optional-service resolution exactly.

## What Changes

- Add an internal `packages/core/src/engine-wiring.ts` exporting
  `buildEngineWiring({ options, config, logger, eventBus })` returning an
  `EngineWiring` object with `mqtt`, `cron`, `http`, `stateManager`,
  `serviceRegistry`, `deviceRegistry`, `deviceVisibility`, `deviceStateStore`,
  `deviceSources`, `energyAggregator`, `roomManager`, `wallManager`,
  `weatherService`, `httpServer`, and `manager`.
- Move service resolution/registration (`resolveService`, the Shelly and HomeKit
  special resolvers, well-known registration order, and the custom-key loop), the
  device registry, device visibility and its change event, the device state store,
  the aggregate device sources, the energy aggregator, the room and wall managers,
  the HTTP server, `AutomationManager`, `wireStateEvents(stateManager, eventBus)`,
  and the execution-completion `onCompletion` event into the new module.
- Keep config merge, `LogBuffer`, loggers, `EventBus`, the log-buffer relay, the
  readiness emitter, the teardown list, `start()`, `stop()`, and the returned
  `Engine` facade in `engine.ts`, consuming the wiring result.
- Preserve construction order, child-logger bindings, every log message, and
  optional-service resolution semantics exactly. Keep all public exports unchanged
  and do not re-export `engine-wiring.ts` from `packages/core/src/index.ts`.
- Update the source-inspection test in `packages/core/tests/state-events.test.ts`
  for the moved `wireStateEvents` call site, and add
  `packages/core/tests/engine-wiring.test.ts` covering the wiring module.
- Add a patch Changeset for `@ts-ha/core`.

## Capabilities

### New Capabilities

- `engine-wiring`: the internal wiring builder that resolves services and
  constructs the engine's services, device sources, managers, and HTTP server in
  the existing order, and installs their event wirings.

### Modified Capabilities

- `state-event-wiring`: the engine's state-event installation now lives in
  `engine-wiring.ts`; `createEngine()` still installs it eagerly before the
  readiness wiring, and `engine.ts` no longer contains the call or the mapping.

## Impact

- Repo: `ts-ha`.
- Packages: `@ts-ha/core` only — `packages/core/src/engine.ts`, new
  `packages/core/src/engine-wiring.ts`, tests, and a changeset. No `@ts-ha/shared`,
  `@ts-ha/web-ui`, or `@ts-ha/cli` source changes.
- APIs/contracts: no public API change; `createEngine`, `createStreamOnlyLogger`,
  `EngineOptions`, `Engine`, `ServiceFactory`, `HomekitServiceContext`, and
  `HomekitServiceFactory` remain exported from `engine.ts` and the barrel. No
  shared contract, no `scripts/contract-inventory.json` entry, no
  dependency-direction edge, and no new dependency.
- Data/config: no configuration, environment variable, persistence format, or
  event payload change.
- Docs: none; user-facing behaviour and the documented API are unchanged.
- Tests: `packages/core/tests/engine.test.ts` stays unchanged as the regression
  proof; `packages/core/tests/state-events.test.ts` has its source-inspection case
  updated; new `packages/core/tests/engine-wiring.test.ts`.
- Release: patch Changeset for `@ts-ha/core`.

## Non-Goals

- Changing startup or teardown order, the readiness gate, teardown steps, or any
  service interface.
- Comment cleanup or rewriting comments in `engine.ts` or `engine-wiring.ts`.
- Splitting `HttpServer` or `AutomationManager` internals.
- Any public API, barrel export, shared contract, or configuration change.
