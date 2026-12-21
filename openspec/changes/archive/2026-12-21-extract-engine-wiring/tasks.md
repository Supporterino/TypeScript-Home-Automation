## 1. Wiring module and engine delegation

- [x] 1.1 Add `packages/core/src/engine-wiring.ts` exporting `EngineWiring` and `buildEngineWiring({ options, config, logger, eventBus })`. Move the component construction from `packages/core/src/engine.ts` verbatim and in the same order: `MqttService`, `CronScheduler`, `HttpClient`, `StateManager`, `wireStateEvents(stateManager, eventBus)`, `ServiceRegistry` with `logger.child({ service: "services" })`, `resolveService`, the well-known service resolvers (including the Shelly `{ http, mqtt, logger }` context and HomeKit `{ http, logger, devices, deviceVisibility }` context), well-known registration order (`notifications`, `weather`, `shelly`, `nanoleaf`, `metrics`, then `homekit`, then custom keys), `DeviceRegistry` and its disabled info message, `DeviceVisibility` and its `device_visibility` change listener, `DeviceStateStore`, `AggregateDeviceSource` over Zigbee, ZigbeeGroup, Shelly, Nanoleaf, and State sources, `EnergyAggregator`, `RoomManager`, `WallManager`, HomeKit resolution/registration, the custom-service loop, `HttpServer` and its disabled info message, `AutomationManager`, and the `automation_execution` completion listener. Return `EngineWiring` with `mqtt`, `cron`, `http`, `stateManager`, `serviceRegistry`, `deviceRegistry`, `deviceVisibility`, `deviceStateStore`, `deviceSources`, `energyAggregator`, `roomManager`, `wallManager`, `weatherService`, `httpServer`, and `manager`. Keep every child-logger `service` binding and log message identical, import types from `./engine.js` with `import type` only, use `.js` relative imports, and do not export the module from `packages/core/src/index.ts`. Verify with `bun run typecheck`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/engine-wiring.ts

- [x] 1.2 In `packages/core/src/engine.ts`, import `buildEngineWiring` from `./engine-wiring.js` and call it with `{ options, config, logger, eventBus }` immediately after the `logBuffer.subscribe` relay, consuming the returned wiring for readiness, teardown, `start()`, `stop()`, and the returned `Engine` facade. Remove the moved service resolution/registration, device registry, visibility, device state store, device sources, energy aggregator, room/wall managers, HTTP server, automation manager, `wireStateEvents`, visibility event, and execution-completion event code, along with imports that become unused; keep type-only imports still referenced by `EngineOptions`, `Engine`, `ServiceFactory`, and `HomekitServiceContext`. Keep config merge, `LogBuffer(2500)`, loggers, `EventBus`, the log-buffer relay, the readiness emitter (`emitReadinessIfChanged` and `mqtt.onConnectionChange`), `wireDeviceEvents` in `start()`, `CoreContext`, the teardown list, `start()`, `stop()`, and all existing exports (`createEngine`, `createStreamOnlyLogger`, `EngineOptions`, `Engine`, `ServiceFactory`, `HomekitServiceContext`, `HomekitServiceFactory`) unchanged in behaviour. Verify with `bun run typecheck` and `bun test packages/core/tests/engine.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/src/engine.ts

## 2. Tests and release

- [x] 2.1 Update the source-inspection case in `packages/core/tests/state-events.test.ts` so it asserts `packages/core/src/engine-wiring.ts` contains exactly one `wireStateEvents(stateManager, eventBus);` call and no `AUTOMATION_ENABLED_PREFIX`, `ROOM_PREFIX`, `ROOM_ASSIGNMENT_PREFIX`, `WALL_PREFIX`, `isReservedStateKey`, or `onAnyChange`, and asserts `packages/core/src/engine.ts` contains no `wireStateEvents` call and none of those mapping symbols. Keep all runtime cases and the public-surface/import cases unchanged. Verify with `bun test packages/core/tests/state-events.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1, 1.2
  - touches: packages/core/tests/state-events.test.ts

- [x] 2.2 Add `packages/core/tests/engine-wiring.test.ts` with `bun:test`, a silent pino logger or recording logger, and source reads of `engine.ts`, `engine-wiring.ts`, `index.ts`, and `scripts/contract-inventory.json`. Cover: the builder result keys with `deviceRegistry`/`httpServer`/`weatherService` null when disabled and no services; service resolution for instances, factories, undefined, Shelly and HomeKit contexts; registration order of well-known, HomeKit, and custom keys; the three event wirings (state event, `device_visibility` on hide, `automation_execution` via `getExecutionRecorder().run`); the source order of component construction; child-logger `service` bindings order; the two disabled-component info messages; `engine.ts` delegating with no component constructors, `resolveService`, or `WELL_KNOWN`; retained config/logging/readiness/teardown/lifecycle pieces; unchanged public exports and type-only `./engine.js` imports; and absence of `engine-wiring`/`buildEngineWiring` from `index.ts` and the contract inventory. Verify with `bun test packages/core/tests/engine-wiring.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1, 1.2
  - touches: packages/core/tests/engine-wiring.test.ts

- [x] 2.3 Add a patch Changeset for `@ts-ha/core` describing the internal engine-wiring extraction, confirming no public API, behaviour, configuration, contract, dependency, or docs change, and listing only `@ts-ha/core`.
  - repo: ts-ha
  - deps: 1.2
  - touches: .changeset/*.md

## 3. Verification

- [x] 3.1 Run `bun test packages/core/tests/engine.test.ts packages/core/tests/state-events.test.ts packages/core/tests/engine-wiring.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test`. Confirm `packages/core/tests/engine.test.ts` is unchanged and passes, `engine.ts` is materially shorter with no service/device-source/manager/HTTP-server construction, `engine-wiring.ts` is not in `packages/core/src/index.ts` or `scripts/contract-inventory.json`, every `./engine.js` import in `engine-wiring.ts` is type-only, and no shared contract or dependency graph changed. Fix findings only inside the touched files.
  - repo: ts-ha
  - deps: 1.2, 2.1, 2.2, 2.3
  - touches: packages/core/src/engine.ts, packages/core/src/engine-wiring.ts, packages/core/tests/state-events.test.ts, packages/core/tests/engine-wiring.test.ts, .changeset/*.md
