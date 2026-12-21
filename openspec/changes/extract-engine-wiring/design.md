## Context

`createEngine()` (`packages/core/src/engine.ts:229-731`) currently owns both the
engine lifecycle and all component construction. After the config merge, `LogBuffer`,
loggers, `EventBus`, and log-buffer relay (`:230-266`), it constructs, in order:

- `MqttService`, `CronScheduler`, `HttpClient`, `StateManager` (`:269-276`);
- `wireStateEvents(stateManager, eventBus)` (`:280`);
- the readiness emitter and `mqtt.onConnectionChange` hook (`:284-293`);
- `ServiceRegistry` with its `services` child logger, `resolveService`, the well-known
  services (`notifications`, `weather`, `shelly`, `nanoleaf`, `metrics`) and their
  registration (`:297-345`);
- `DeviceRegistry` and its disabled message (`:349-368`);
- `DeviceVisibility` and its `device_visibility` change event (`:374-383`);
- `DeviceStateStore` (`:390-394`);
- `AggregateDeviceSource` over `ZigbeeDeviceSource`,
  `ZigbeeGroupDeviceSource`, `ShellyDeviceSource`, `NanoleafDeviceSource`, and
  `StateDeviceSource` (`:401-437`);
- `EnergyAggregator`, `RoomManager`, `WallManager` (`:441-460`);
- HomeKit resolution and registration, then the custom-service loop (`:464-497`);
- `HttpServer` and its disabled message (`:501-516`);
- `AutomationManager` and the `automation_execution` completion listener (`:518-534`).

The lifecycle half stays in `engine.ts`: config merge, `LogBuffer(2500)`, primary and
stream-only loggers, `EventBus`, log-buffer relay, readiness emitter, teardown list
(`:555-574`), `start()` (`:596-709`), `stop()` (`:711-729`), and the returned `Engine`
facade (`:576-595`).

Existing internal-helper precedent: `packages/core/src/events/state-events.ts` is
imported by `engine.ts` and deliberately absent from `packages/core/src/index.ts`.
The repo's source-inspection test pattern lives in
`packages/core/tests/http-server-structure.test.ts`.

One hard constraint: `openspec/specs/state-event-wiring/spec.md` requires
`packages/core/src/engine.ts` itself to call `wireStateEvents(stateManager, eventBus)`,
and `packages/core/tests/state-events.test.ts:174-186` inspects `engine.ts` for that
exact call. Moving the call requires updating that requirement and test.

## Goals / Non-Goals

**Goals**

- One internal wiring module that builds and connects the engine's components and
  returns them as an `EngineWiring` bundle.
- `createEngine()` becomes a thin lifecycle/facade function consuming that bundle.
- Construction order, child-logger bindings, log messages, optional-service
  resolution, event wiring, public API, and start/stop behaviour stay identical.
- No runtime circular import between `engine.ts` and `engine-wiring.ts`.

**Non-Goals**

- Changing startup or teardown order, the readiness gate, teardown steps, service
  interfaces, or comment wording.
- Extracting `wireDeviceEvents` (it is called from `start()` and stays in
  `engine.ts`), `HttpServer` internals, or `AutomationManager` internals.
- Any public API, barrel export, shared contract, configuration, or docs change.

## Decisions

### D1 — Module shape: a builder function returning an `EngineWiring` object

`packages/core/src/engine-wiring.ts` exports:

```ts
export interface EngineWiring {
  mqtt: MqttService;
  cron: CronScheduler;
  http: HttpClient;
  stateManager: StateManager;
  serviceRegistry: ServiceRegistry;
  deviceRegistry: DeviceRegistry | null;
  deviceVisibility: DeviceVisibility;
  deviceStateStore: DeviceStateStore;
  deviceSources: AggregateDeviceSource;
  energyAggregator: EnergyAggregator;
  roomManager: RoomManager;
  wallManager: WallManager;
  weatherService: WeatherService | null;
  httpServer: HttpServer | null;
  manager: AutomationManager;
}

export function buildEngineWiring(input: {
  options: EngineOptions;
  config: Config;
  logger: Logger;
  eventBus: EventBus;
}): EngineWiring
```

`weatherService` is in the bundle because `start()` passes it to
`httpServer?.setWeatherService(weatherService, config.weather)` (`engine.ts:620`);
`cron` and `deviceStateStore` are needed by the teardown list and `start()` loads.
`httpServerPort` is not in the bundle: `engine.ts` derives it from
`config.httpServer.port` for the startup log line. `notificationService`,
`shellyService`, and `nanoleafService` remain local to the wiring module because no
lifecycle code reads them directly.

Rejected: a class builder (the repo models wiring units as functions, e.g.
`wireStateEvents`, `wireDeviceEvents`); passing a readiness callback into the builder
(the request keeps the readiness emitter in `engine.ts`); splitting into several
builders (larger API surface for no benefit); leaving construction inline.

### D2 — Type-only cycle avoidance

`engine.ts` imports `buildEngineWiring` (and optionally `type EngineWiring`) from
`./engine-wiring.js`. `engine-wiring.ts` imports `EngineOptions`, `ServiceFactory`,
and the HomeKit context/factory types from `./engine.js` using `import type` only.
TypeScript erases those imports, so there is no runtime cycle. `Engine` stays
declared in `engine.ts` and is not needed by the wiring module.

Rejected: moving `EngineOptions` and friends to a new `engine-types.ts` (larger diff,
changes the declaration site of public types); duplicating the types in the wiring
module (drift risk); a runtime import of `engine.ts` (would create a cycle).

### D3 — Move construction verbatim, keeping order, loggers, and messages

The blocks in `engine.ts:269-534` move into `buildEngineWiring` in the same order,
with the same comments and the same child-logger names (`mqtt`, `cron`, `http`,
`state`, `services`, per-service keys, `device-registry`, `visibility`,
`device-state`, `devices-zigbee`, `devices-zigbee-group`, `devices-shelly`,
`devices-nanoleaf`, `devices-state`, `devices`, `energy`, `rooms`, `walls`,
`homekit`, `http-server`, `manager`) and the same two disabled-component `info`
messages. The three event wirings move with them:

- `wireStateEvents(stateManager, eventBus)` stays immediately after `StateManager`;
- `deviceVisibility.onChange(...)` emits `device_visibility`;
- `manager.getExecutionRecorder().onCompletion(...)` emits `automation_execution`.

`createEngine()` calls `buildEngineWiring({ options, config, logger, eventBus })`
after the log-buffer relay and destructures the result. It then installs the
readiness emitter using `mqtt` from the result. In the original code the
`mqtt.onConnectionChange` hook was registered after `wireStateEvents` and before
`ServiceRegistry` construction; after the extraction it is registered immediately
after the wiring builder returns, still before `start()` and before any MQTT
connection. `wireStateEvents` is still installed before the readiness wiring, and no
connection event can occur before `start()` calls `mqtt.connect()`. This is the
narrowest ordering change required to keep readiness in `engine.ts`.

`engine.ts` keeps its `EngineOptions`/`Engine` interfaces and therefore keeps
type-only imports for the component types they mention; runtime imports that moved
are removed, and Biome's unused-import rule enforces the cleanup. `wireDeviceEvents`
and `CoreContext` remain used in `start()`.

Rejected: passing a pre-built `mqtt` or readiness hook into the builder (the builder
would need a second phase); keeping a second copy of any construction in `engine.ts`
(acceptance requires it be gone).

### D4 — State-event-wiring spec and test relocation

The runtime invariant in `state-event-wiring` is unchanged — one eager installation
before readiness, kept for the engine's lifetime, mapping confined to
`events/state-events.ts` — but the call site moves to `engine-wiring.ts`. This change
modifies the "Engine Installs the State Event Wiring" requirement to name
`engine-wiring.ts` as the call site and adds a requirement that neither `engine.ts`
nor `engine-wiring.ts` contains the mapping. `packages/core/tests/state-events.test.ts`
is updated so its source-inspection case checks `engine-wiring.ts` for the single call
and checks both files for absence of the mapping symbols; all runtime cases stay
unchanged.

Rejected: leaving `wireStateEvents` in `engine.ts` (contradicts the request and
would require exposing `stateManager` early or splitting the builder); leaving the
test and spec unchanged (they would fail or contradict the new location).

### D5 — Tests and release

`packages/core/tests/engine.test.ts` stays untouched and is the regression proof for
construction, startup, rollback, and shutdown. A new
`packages/core/tests/engine-wiring.test.ts` follows core test conventions (`bun:test`,
module-level silent pino, recording logger for child/info assertions, source reads
like `http-server-structure.test.ts`) and covers the `engine-wiring` spec scenarios.
A patch Changeset for `@ts-ha/core` records the internal extraction per repo
convention. No docs change: the API and behaviour are unchanged and the internal file
layout is not documented.

## Contract Changes

None. No `@ts-ha/shared` symbol, `scripts/contract-inventory.json` entry,
`packages/core/src/index.ts` export, dependency-direction edge, or dependency
changes. `engine-wiring.ts` is internal to `@ts-ha/core`; the existing `core` →
`shared` edge is the only one involved.

## Risks / Trade-offs

- **Spec/test conflict on the call site** → `state-event-wiring` spec and
  `state-events.test.ts` are explicitly updated; runtime behaviour is unchanged.
- **Readiness hook moves later in construction** → registered after the builder
  returns but before `start()`; MQTT is disconnected until `start()` connects, so no
  connection-change event can be missed. `wireStateEvents` remains before readiness.
- **Runtime cycle** → avoided by `import type` from `./engine.js`; a source-inspection
  test asserts every import from `./engine.js` is type-only. The package dependency
  guard only checks package edges, so this internal invariant needs the test.
- **Construction drift** → order, constructor calls, child-logger bindings, and log
  messages are asserted by `engine-wiring.test.ts`; the unchanged `engine.test.ts`
  covers end-to-end behaviour. A future author could still add construction elsewhere
  in `engine.ts`; the source check guards the named constructors.
- **`EngineWiring` grows** → future `start()`/`stop()` needs must add fields to the
  bundle rather than reaching back into the builder; this is intentional.
- **Changeset assumption** → included per repo release convention even though the
  extraction is internal; dropping the changeset task does not affect code or tests.
- **Comment cleanup is out of scope** → comments travel with their blocks; a separate
  request may tidy them.

## Migration Plan

No data, API, or configuration migration. Behaviour and persisted formats are
unchanged; rollback is a code revert.

## Open Questions

None. The request fixes the module path, builder signature, result fields, retained
engine responsibilities, and acceptance criteria. The assumption that the
`state-event-wiring` requirement and its source-inspection test should be updated to
the new call site is recorded above.
