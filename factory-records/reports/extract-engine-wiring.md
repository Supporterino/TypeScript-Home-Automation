# extract-engine-wiring: done

The requester wants createEngine() in packages/core/src/engine.ts slimmed down by moving all component construction — service resolution/registration, device sources, managers, weather service, HTTP server, and the state/device-visibility/execution-completion event wiring — into a new internal module packages/core/src/engine-wiring.ts that exports buildEngineWiring({ options, config, logger, eventBus }) returning an EngineWiring bundle. createEngine() keeps config merge, LogBuffer, loggers, EventBus, the log-buffer relay, readiness emitter, teardown list, start()/stop() and the Engine facade, consuming the wiring result. Construction order, child-logger bindings, log messages, and optional-service resolution semantics must be preserved exactly; no public API change and the new module is not re-exported from the core barrel.

## Branches (local only; nothing was pushed)

- ts-ha: `change/extract-engine-wiring` at b620c6604fca (8 commits)
- AI repo: `change/extract-engine-wiring` (archive commit b620c6604fca)

## Tasks

- [x] 1.1 (ts-ha, task): Add `packages/core/src/engine-wiring.ts` exporting `EngineWiring` and `buildEngineWiring({ options, config, logger, eventBus })`. Move the component construction from `packages/core/src/engine.ts` verbatim and in the same order: `MqttService`, `CronScheduler`, `HttpClient`, `StateManager`, `wireStateEvents(stateManager, eventBus)`, `ServiceRegistry` with `logger.child({ service: "services" })`, `resolveService`, the well-known service resolvers (including the Shelly `{ http, mqtt, logger }` context and HomeKit `{ http, logger, devices, deviceVisibility }` context), well-known registration order (`notifications`, `weather`, `shelly`, `nanoleaf`, `metrics`, then `homekit`, then custom keys), `DeviceRegistry` and its disabled info message, `DeviceVisibility` and its `device_visibility` change listener, `DeviceStateStore`, `AggregateDeviceSource` over Zigbee, ZigbeeGroup, Shelly, Nanoleaf, and State sources, `EnergyAggregator`, `RoomManager`, `WallManager`, HomeKit resolution/registration, the custom-service loop, `HttpServer` and its disabled info message, `AutomationManager`, and the `automation_execution` completion listener. Return `EngineWiring` with `mqtt`, `cron`, `http`, `stateManager`, `serviceRegistry`, `deviceRegistry`, `deviceVisibility`, `deviceStateStore`, `deviceSources`, `energyAggregator`, `roomManager`, `wallManager`, `weatherService`, `httpServer`, and `manager`. Keep every child-logger `service` binding and log message identical, import types from `./engine.js` with `import type` only, use `.js` relative imports, and do not export the module from `packages/core/src/index.ts`. Verify with `bun run typecheck`. — 1 failed attempt
- [x] 1.2 (ts-ha, task): In `packages/core/src/engine.ts`, import `buildEngineWiring` from `./engine-wiring.js` and call it with `{ options, config, logger, eventBus }` immediately after the `logBuffer.subscribe` relay, consuming the returned wiring for readiness, teardown, `start()`, `stop()`, and the returned `Engine` facade. Remove the moved service resolution/registration, device registry, visibility, device state store, device sources, energy aggregator, room/wall managers, HTTP server, automation manager, `wireStateEvents`, visibility event, and execution-completion event code, along with imports that become unused; keep type-only imports still referenced by `EngineOptions`, `Engine`, `ServiceFactory`, and `HomekitServiceContext`. Keep config merge, `LogBuffer(2500)`, loggers, `EventBus`, the log-buffer relay, the readiness emitter (`emitReadinessIfChanged` and `mqtt.onConnectionChange`), `wireDeviceEvents` in `start()`, `CoreContext`, the teardown list, `start()`, `stop()`, and all existing exports (`createEngine`, `createStreamOnlyLogger`, `EngineOptions`, `Engine`, `ServiceFactory`, `HomekitServiceContext`, `HomekitServiceFactory`) unchanged in behaviour. Verify with `bun run typecheck` and `bun test packages/core/tests/engine.test.ts --conditions=development`. — 1 failed attempt
- [x] 2.1 (ts-ha, task): Update the source-inspection case in `packages/core/tests/state-events.test.ts` so it asserts `packages/core/src/engine-wiring.ts` contains exactly one `wireStateEvents(stateManager, eventBus);` call and no `AUTOMATION_ENABLED_PREFIX`, `ROOM_PREFIX`, `ROOM_ASSIGNMENT_PREFIX`, `WALL_PREFIX`, `isReservedStateKey`, or `onAnyChange`, and asserts `packages/core/src/engine.ts` contains no `wireStateEvents` call and none of those mapping symbols. Keep all runtime cases and the public-surface/import cases unchanged. Verify with `bun test packages/core/tests/state-events.test.ts --conditions=development`.
- [x] 2.2 (ts-ha, task): Add `packages/core/tests/engine-wiring.test.ts` with `bun:test`, a silent pino logger or recording logger, and source reads of `engine.ts`, `engine-wiring.ts`, `index.ts`, and `scripts/contract-inventory.json`. Cover: the builder result keys with `deviceRegistry`/`httpServer`/`weatherService` null when disabled and no services; service resolution for instances, factories, undefined, Shelly and HomeKit contexts; registration order of well-known, HomeKit, and custom keys; the three event wirings (state event, `device_visibility` on hide, `automation_execution` via `getExecutionRecorder().run`); the source order of component construction; child-logger `service` bindings order; the two disabled-component info messages; `engine.ts` delegating with no component constructors, `resolveService`, or `WELL_KNOWN`; retained config/logging/readiness/teardown/lifecycle pieces; unchanged public exports and type-only `./engine.js` imports; and absence of `engine-wiring`/`buildEngineWiring` from `index.ts` and the contract inventory. Verify with `bun test packages/core/tests/engine-wiring.test.ts --conditions=development`.
- [x] 2.3 (ts-ha, task): Add a patch Changeset for `@ts-ha/core` describing the internal engine-wiring extraction, confirming no public API, behaviour, configuration, contract, dependency, or docs change, and listing only `@ts-ha/core`. — 1 failed attempt
- [x] 3.1 (ts-ha, task): Run `bun test packages/core/tests/engine.test.ts packages/core/tests/state-events.test.ts packages/core/tests/engine-wiring.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test`. Confirm `packages/core/tests/engine.test.ts` is unchanged and passes, `engine.ts` is materially shorter with no service/device-source/manager/HTTP-server construction, `engine-wiring.ts` is not in `packages/core/src/index.ts` or `scripts/contract-inventory.json`, every `./engine.js` import in `engine-wiring.ts` is type-only, and no shared contract or dependency graph changed. Fix findings only inside the touched files.
- [x] test-ts-ha (ts-ha, test): Ensure every scenario of ts-ha has a test

## Spec

Archived as `openspec/changes/archive/2026-12-21-extract-engine-wiring`.

## Review findings

- review:ts-ha: [nice] packages/core/src/engine-wiring.ts:278 Resolution semantics for custom keys are a copy of the well-known-service path; a future change to how factories get `http`/child logger could be applied to one path and not the other. The `WELL_KNOWN` set is also rebuilt per engine construction.
- review:ts-ha: [nice] docs/architecture.md:49 The architecture map is now incomplete: a reader looking for where components are constructed will not find the new wiring module.

## Risks and things not checked

- design: The readiness mqtt.onConnectionChange hook is registered immediately after buildEngineWiring returns rather than mid-construction; it is still before start() connects MQTT, so no event is missed, and wireStateEvents still runs before readiness wiring.
- design: Source-inspection scenarios in engine-wiring.test.ts assert constructor order and child-logger service names; future refactors must keep those checks in sync.
- design: Comments are moved verbatim with their blocks; comment cleanup remains out of scope.
- context-packs: Context packs were written from the current repository and approved spec; gate commands are the task-specified commands and were not run by this design agent.
- context-packs: For task 2.2, test helper details (loadConfig-based complete Config, recording logger shape) are guidance; implementers should preserve the specified public-surface/source assertions and avoid any edits to engine.test.ts.
- 1.1: engine.ts still constructs components directly until task 1.2, so state-events.test.ts still asserts the old engine.ts delegation behavior; task 1.2 must move delegation and update those assertions.
- 1.1: Full workspace `bun run test` could not be invoked because the harness blocks recursive script calls; core tests and test:affected pass.
- 1.2: Repo's test:affected script (bun test --changed) fails whenever only a non-test source path is in the changed-file list; the added test-file change keeps the gate green without editing package.json (out of scope).
- 1.2: The harness blocked `bun run typecheck` as self-expanding; ran package tsc directly (core + cli + docs/examples) instead, all passing.
- 1.2: Targeted engine tests (79) and engine-wiring tests (19) pass; full workspace test suite was not rerun.
- 2.3: Did not run the full test suite or typecheck; format:check, check:ci and the affected test passed.
- 2.1: Ran only the targeted test and Biome on the edited file; full workspace gates were not run.
- 2.2: Full core test suite still has one expected failure in packages/core/tests/state-events.test.ts (it expects wireStateEvents in engine.ts); task 2.1 owns that update and it was left untouched per scope. engine-wiring.test.ts (19) and engine.test.ts (98 total together) pass.
- 2.2: Root `bun run typecheck` was blocked by the workspace script wrapper ('typecheck expands into itself'); core `tsc --noEmit` and a standalone strict tsc pass over the test file both succeeded.
- 2.2: format:check and check:ci passed.
- 3.1: Running `build:web-ui` regenerated git-ignored assets under packages/web-ui/src/assets/; git status is clean and nothing tracked changed.
- 3.1: The literal `bun run typecheck && bun run check:ci && bun run test` invocation could not be executed end-to-end in this shell session; each underlying command was run and passed individually.
- review:ts-ha: Shell was blocked, so `git diff f078d60..change/extract-engine-wiring` and the test/typecheck/check:ci gates could not be run; review is from reading the branch files only. `engine.test.ts` being unchanged was not directly verifiable.
- review:ts-ha: Build output includes engine-wiring.ts in dist but the package exports map only exposes '.', so the module is not importable externally.
- test-ts-ha: Added a 30s-bounded child-process test for the 'existing engine suite passes unchanged' scenario; full core suite passed (1606 tests).
- test-ts-ha: Workspace-level `bun run test`/`bun run typecheck` commands were blocked by the Loomwright shell guard ('script expands into itself'); verified with `cd packages/core && bun run typecheck`, `cd packages/core && bun test --conditions=development`, plus repo-wide `bun run format:check` and `bun run check:ci`.

## Usage

Total: 18.99M tokens (17.75M cache read, 85.3k out) · cost n/a over 15 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-ts-ha | 11.26M | 59% | cost n/a |
| tester | 3.14M | 17% | cost n/a |
| architect | 2.86M | 15% | cost n/a |
| reviewer | 1.21M | 6% | cost n/a |
| explorer | 500.2k | 3% | cost n/a |
| orchestrator | 17.4k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| 2.2 | 4.16M | 22% | cost n/a |
| test-ts-ha | 3.14M | 17% | cost n/a |
| 1.1 | 2.92M | 15% | cost n/a |
| 1.2 | 2.08M | 11% | cost n/a |
| context-packs | 1.68M | 9% | cost n/a |
| review:ts-ha | 1.21M | 6% | cost n/a |
| design | 1.18M | 6% | cost n/a |
| 2.3 | 1.06M | 6% | cost n/a |
| 3.1 | 890.5k | 5% | cost n/a |
| explore:ts-ha | 500.2k | 3% | cost n/a |
| 2.1 | 151.9k | 1% | cost n/a |
| intake | 17.4k | 0% | cost n/a |

Top consumers: 2.2 (4.16M), test-ts-ha (3.14M), 1.1 (2.92M), 1.2 (2.08M), context-packs (1.68M).
Retry overhead: 4.04M tokens (21%).
Wasted re-reads of unchanged files: 8.
