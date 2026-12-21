# engine-wiring Specification

## Purpose

TBD - created by archiving change extract-engine-wiring. Update Purpose after archive.

## Requirements

### Requirement: Wiring Builder Signature and Result

`packages/core/src/engine-wiring.ts` MUST export
`buildEngineWiring({ options, config, logger, eventBus })` returning an
`EngineWiring` object with `mqtt`, `cron`, `http`, `stateManager`,
`serviceRegistry`, `deviceRegistry`, `deviceVisibility`, `deviceStateStore`,
`deviceSources`, `energyAggregator`, `roomManager`, `wallManager`,
`weatherService`, `httpServer`, and `manager`.

#### Scenario: The builder returns the constructed components

- **WHEN** `buildEngineWiring` is called with HTTP port 0, device registry
  disabled, and no services
- **THEN** the result exposes all fifteen keys, `deviceRegistry`, `httpServer`,
  and `weatherService` are `null`, and the remaining values are the constructed
  component instances

### Requirement: Wiring Module Stays Internal

The wiring module MUST stay internal to `@ts-ha/core`. It MUST NOT be exported
from `packages/core/src/index.ts`, MUST NOT become a `@ts-ha/shared` contract or
a `scripts/contract-inventory.json` entry, and MUST NOT add a dependency or a
dependency-direction edge.

#### Scenario: The wiring module is absent from the public surface

- **WHEN** `packages/core/src/index.ts` and `scripts/contract-inventory.json`
  are inspected
- **THEN** neither lists `engine-wiring` or `buildEngineWiring`

### Requirement: Optional Service Resolution

`buildEngineWiring` MUST preserve optional-service resolution: `undefined`
resolves to `null` and is not registered; a function is called as a factory with
`http` and `logger.child({ service: key })`; an instance is used as-is. Shelly
receives `{ http, mqtt, logger }` and HomeKit receives
`{ http, logger, devices, deviceVisibility }`.

#### Scenario: An instance is registered as-is and a factory receives http and a child logger

- **WHEN** `services.notifications` is an instance and `services.weather` is a
  factory
- **THEN** the instance is registered under `notifications`, the weather factory
  receives `http` and `logger.child({ service: "weather" })`, and its result is
  registered under `weather`

#### Scenario: Undefined services are skipped

- **WHEN** `services.notifications` is omitted and `services.weather` is
  `undefined`
- **THEN** neither key is registered and `weatherService` is `null`

#### Scenario: Shelly and HomeKit factories receive their distinct contexts

- **WHEN** shelly and homekit factories are supplied
- **THEN** shelly receives `{ http, mqtt, logger: child("shelly") }`, homekit
  receives `{ http, logger: child("homekit"), devices: deviceSources,
  deviceVisibility }`, and both register under their keys

### Requirement: Service Registration Order

Well-known services MUST register in order `notifications`, `weather`, `shelly`,
`nanoleaf`, `metrics`, then `homekit`, then custom keys. Custom keys MUST accept
instances or factories, resolve factories with `http` and
`logger.child({ service: key })`, and register after every well-known key.

#### Scenario: Well-known services register before HomeKit and custom services

- **WHEN** `services` supplies notifications, weather, shelly, nanoleaf, metrics,
  homekit, and a custom key `custom`
- **THEN** `serviceRegistry.keys()` lists `notifications`, `weather`, `shelly`,
  `nanoleaf`, `metrics`, `homekit`, `custom` in that order

#### Scenario: Custom services accept instances and factories

- **WHEN** `services` has custom key `custom-factory` as a factory and
  `custom-instance` as an instance
- **THEN** the factory receives `http` and
  `logger.child({ service: "custom-factory" })`, and both keys are registered

### Requirement: Event Wiring Installed by the Builder

`buildEngineWiring` MUST install three event wirings against the supplied
`eventBus`: `wireStateEvents(stateManager, eventBus)`; a
`deviceVisibility.onChange` listener emitting
`{ category: "device_visibility", qualifiedId, hidden }`; and a
`manager.getExecutionRecorder().onCompletion` listener emitting
`{ category: "automation_execution", automation, trigger, durationMs, outcome }`.

#### Scenario: State changes are wired eagerly

- **WHEN** `stateManager.set("night_mode", true)` is called on the returned wiring
- **THEN** `eventBus` emits
  `{ category: "state", key: "night_mode", value: true, previous: undefined }`

#### Scenario: A visibility change emits the device_visibility event

- **WHEN** `deviceVisibility.hide("zigbee:0xaaa")` is called on the returned wiring
- **THEN** `eventBus` emits exactly
  `{ category: "device_visibility", qualifiedId: "zigbee:0xaaa", hidden: true }`

#### Scenario: An execution completion emits the automation_execution event

- **WHEN** `manager.getExecutionRecorder().run("my-automation", trigger, async () => {})`
  completes on the returned wiring
- **THEN** `eventBus` receives an `automation_execution` event with automation
  `"my-automation"`, the trigger, a numeric `durationMs`, and outcome `"success"`

### Requirement: Construction Order Preserved

`buildEngineWiring` MUST construct components in the existing order:
`MqttService`, `CronScheduler`, `HttpClient`, `StateManager`, state-event wiring,
`ServiceRegistry`, services, `DeviceRegistry`, `DeviceVisibility` with its
listener, `DeviceStateStore`, `AggregateDeviceSource` (Zigbee, ZigbeeGroup,
Shelly, Nanoleaf, State), `EnergyAggregator`, `RoomManager`, `WallManager`,
HomeKit, custom services, `HttpServer`, `AutomationManager`, and its completion
listener.

#### Scenario: Components construct in the preserved order

- **WHEN** `packages/core/src/engine-wiring.ts` is inspected
- **THEN** `new MqttService`, `new CronScheduler`, `new HttpClient`,
  `new StateManager`, `wireStateEvents(stateManager, eventBus)`,
  `new ServiceRegistry`, `new DeviceRegistry`, `new DeviceVisibility`,
  `deviceVisibility.onChange`, `new DeviceStateStore`,
  `new AggregateDeviceSource` with Zigbee, ZigbeeGroup, Shelly, Nanoleaf, and
  State sources in that order, `new EnergyAggregator`, `new RoomManager`,
  `new WallManager`, HomeKit resolution, the custom-service loop,
  `new HttpServer`, `new AutomationManager`, and
  `manager.getExecutionRecorder().onCompletion` appear in that order

### Requirement: Child Logger Bindings and Log Messages Preserved

`buildEngineWiring` MUST keep every `logger.child({ service: <name> })` binding
and every log message exactly as in `engine.ts`, including the
`"Device registry disabled (DEVICE_REGISTRY_ENABLED=false) — set to true to enable automatic device discovery"`
and
`"HTTP server disabled (HTTP_PORT=0) — health probes and webhook triggers unavailable"`
info messages.

#### Scenario: Child loggers keep their service bindings

- **WHEN** `buildEngineWiring` is called with a recording logger, HTTP port 0,
  device registry disabled, and no services
- **THEN** `logger.child` receives `{ service: "mqtt" }`, `"cron"`, `"http"`,
  `"state"`, `"services"`, `"visibility"`, `"device-state"`, `"devices-zigbee"`,
  `"devices-zigbee-group"`, `"devices-shelly"`, `"devices-nanoleaf"`,
  `"devices-state"`, `"devices"`, `"energy"`, `"rooms"`, `"walls"`, and
  `"manager"` in that order

#### Scenario: Disabled components log their existing messages

- **WHEN** `buildEngineWiring` is called with the device registry disabled and
  HTTP port 0
- **THEN** `logger.info` is called with the device-registry-disabled message and
  the HTTP-server-disabled message above

### Requirement: Engine Delegation and Public Surface Preserved

`createEngine()` MUST consume the `EngineWiring` returned by `buildEngineWiring()`
and MUST NOT construct services, device sources, managers, or the HTTP server
itself. It MUST retain config merge, `LogBuffer`, loggers, `EventBus`, the
log-buffer relay, the readiness emitter, the teardown list, `start()`, `stop()`,
and the `Engine` facade. `engine.ts` MUST keep its public exports;
`engine-wiring.ts` MUST import from `./engine.js` using `import type` only.

#### Scenario: createEngine consumes the wiring result and constructs no components

- **WHEN** `packages/core/src/engine.ts` is inspected
- **THEN** it imports `buildEngineWiring` from `./engine-wiring.js`, calls it with
  `{ options, config, logger, eventBus }`, and contains no `new MqttService`,
  `new CronScheduler`, `new HttpClient`, `new StateManager`,
  `new ServiceRegistry`, `new DeviceRegistry`, `new DeviceVisibility`,
  `new DeviceStateStore`, `new AggregateDeviceSource`,
  `new ZigbeeDeviceSource`, `new ZigbeeGroupDeviceSource`,
  `new ShellyDeviceSource`, `new NanoleafDeviceSource`,
  `new StateDeviceSource`, `new EnergyAggregator`, `new RoomManager`,
  `new WallManager`, `new HttpServer`, or `new AutomationManager`, and no
  `resolveService` or `WELL_KNOWN`

#### Scenario: engine.ts retains config, logging, readiness, teardown, and lifecycle

- **WHEN** `packages/core/src/engine.ts` is inspected
- **THEN** it still contains `loadConfig()`, `new LogBuffer(2500)`,
  `createStreamOnlyLogger`, `new EventBus()`, the `logBuffer.subscribe` relay,
  `emitReadinessIfChanged`, `mqtt.onConnectionChange`, `teardownSteps`,
  `runTeardown`, `async start()`, `async stop()`, and the returned `Engine` object

#### Scenario: Public exports and type-only imports are preserved

- **WHEN** `packages/core/src/engine.ts`, `packages/core/src/engine-wiring.ts`,
  and `packages/core/src/index.ts` are inspected
- **THEN** `engine.ts` still exports `createEngine`, `createStreamOnlyLogger`,
  `Engine`, `EngineOptions`, `ServiceFactory`, `HomekitServiceContext`, and
  `HomekitServiceFactory`; `index.ts` re-exports them and not `engine-wiring` or
  `buildEngineWiring`; and every import from `./engine.js` in `engine-wiring.ts`
  is `import type`

#### Scenario: The existing engine suite passes unchanged

- **WHEN** `bun test packages/core/tests/engine.test.ts --conditions=development`
  runs
- **THEN** every test passes without modification, including construction,
  service registration, startup rollback, and graceful stop
