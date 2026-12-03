# Engine

## Purpose

The Engine is the top-level orchestrator that wires together all services, loads automations, and manages the start/stop lifecycle of the home automation system. It is created via the `createEngine()` factory function — there is no `Engine` class.

## Requirements

### Requirement: Engine Creation

The system MUST provide a `createEngine(options: EngineOptions): Engine` factory function.

`EngineOptions` fields:

| Field | Required | Description |
|-------|----------|-------------|
| `automationsDir` | **Yes** | Path to directory containing automation `.ts`/`.js` files |
| `recursive` | No | Whether to scan subdirectories recursively (default: `false`) |
| `config` | No | Partial override of environment-derived `Config` |
| `logger` | No | Pre-configured pino `Logger` instance |
| `state` | No | `StateManagerOptions` (persist/filePath/flushIntervalMs) |
| `deviceRegistry` | No | Options including `names` (DeviceNiceNames), `persist`, `filePath` |
| `stateToggles` | No | Static list of `{ stateKey, name }` presented as toggle devices |
| `services` | No | Map of service key → instance or `ServiceFactory` function |

`stateToggles` is engine-level rather than an option of the HomeKit service.
Toggles are presented through the shared device source abstraction and consumed
by every sink, so configuring them inside one sink would withhold them from the
others. Supplying `stateToggles` under the HomeKit service options MUST fail
configuration validation with a message naming the engine-level setting.

The returned `Engine` object MUST expose:

```ts
interface Engine {
  start(): Promise<void>;
  stop(): Promise<void>;
  readonly config: Config;
  readonly logger: Logger;
  readonly mqtt: MqttService;
  readonly http: HttpClient;
  readonly state: StateManager;
  readonly notifications: NotificationService | null;
  readonly services: ServiceRegistry;
  readonly manager: AutomationManager;
  readonly deviceRegistry: DeviceRegistry | null;
  readonly devices: DeviceSourceRegistry;
}
```

`devices` is the aggregate accessor spanning every configured device source. It
is always present: a source that is not configured is reported as unavailable
rather than causing the accessor to be absent.

`deviceRegistry` is retained alongside it. It remains the Zigbee-specific
tracking surface that automations receive through `AutomationContext`, and it is
the substrate the Zigbee device source is built over.

#### Scenario: State toggles are configured at engine level

- **WHEN** `createEngine()` is called with `stateToggles` listing one entry
- **THEN** a toggle device is presented for that state key regardless of whether
  the HomeKit service is configured

#### Scenario: The HomeKit location is rejected

- **WHEN** `stateToggles` is supplied under the HomeKit service options
- **THEN** configuration validation fails with a message naming the engine-level
  setting

#### Scenario: The device accessor is always present

- **WHEN** an engine is created with no Shelly, Nanoleaf, or toggle configuration
- **THEN** `devices` is present and reports those sources as unavailable rather
  than being null

### Requirement: Startup Sequence (start())

Startup MUST follow the order in the scenarios below. An absent or failing source
MUST NOT fail startup. Any startup failure MUST roll back through the same ordered
teardown as `stop()`, skipping the graceful-only persistence steps, and MUST
re-throw the original error. Rollback MUST leave the engine restartable, and the
context MUST carry a `deviceSourcesStarted` signal.

#### Scenario: Startup steps run in order

- **WHEN** the engine starts
- **THEN** it warns about an empty `HTTP_TOKEN`, sets the HTTP server references,
  mounts plugin routes, listens, loads persisted state, loads the device registry,
  calls `onStart()`, connects MQTT, starts the device sources, starts the device
  registry, discovers automations, notifies plugins of engine readiness, and marks
  the engine started on the HTTP server (the readiness flag) — in that order

#### Scenario: Routes mount before the server listens

- **WHEN** a service plugin mounts routes
- **THEN** it does so before the HTTP server listens and before its `onStart()`
  runs, so the plugin MUST obtain its logger in `onStart()` and read it lazily in
  its handlers

#### Scenario: Outside the engine no signal is supplied

- **WHEN** a service runs standalone, outside `createEngine()`
- **THEN** its context carries no `deviceSourcesStarted` signal

#### Scenario: An unconfigured source does not fail startup

- **WHEN** the engine starts with no Nanoleaf service registered
- **THEN** startup completes and the Nanoleaf source is reported as unavailable

#### Scenario: A failing source is isolated

- **WHEN** one device source throws while starting
- **THEN** the failure is logged, that source is reported as unavailable, and the
  remaining sources and the engine still start

#### Scenario: Sources precede automation discovery

- **WHEN** an automation's `onStart()` runs during discovery
- **THEN** the aggregate device accessor is already populated

#### Scenario: Engine-ready follows sources and automations

- **WHEN** the engine reaches the engine-ready step
- **THEN** every device source has been started and every automation has been
  registered before the notification is delivered

#### Scenario: Engine readiness is not gated on enumeration

- **WHEN** a plugin needs to wait for a source that has not yet enumerated
- **THEN** the plugin schedules the wait and returns, and the engine reports
  started without waiting for the source

#### Scenario: A plugin can await the device-sources-started signal

- **WHEN** a plugin awaits the `deviceSourcesStarted` signal from the context it
  was given
- **THEN** the signal resolves after every device source has been started or has
  failed to start, and before automations are registered

#### Scenario: A failing engine-ready hook does not fail startup

- **WHEN** a plugin's `onEngineReady()` throws or times out
- **THEN** the error is logged, other plugins are still notified, and the engine
  remains started

#### Scenario: Web UI mounts as an ordinary service plugin

- **WHEN** the engine starts with the web UI plugin registered
- **THEN** its routes are mounted in the service-plugin step and there is no
  separate web-UI startup step

#### Scenario: A plugin's logger is available after onStart

- **WHEN** a service plugin mounts routes in step 3 and receives its logger in
  the step-7 `onStart()` hook
- **THEN** a request serviced after startup can log through that logger

#### Scenario: A failed start stops device sources and disconnects MQTT

- **WHEN** startup fails before completion
- **THEN** rollback invokes the device-source stop and MQTT disconnect steps before
  re-throwing the startup error, even when the failure happened before those
  resources fully started

#### Scenario: Rollback skips graceful-only persistence

- **WHEN** startup fails and rolls back
- **THEN** the device registry is not saved, `stateManager.flush()` is not called,
  and the device-state store is not flushed

#### Scenario: A failing rollback step is logged and isolated

- **WHEN** a rollback step rejects, for example stopping the device sources
- **THEN** the error is logged as `"Shutdown step failed"` with the step label
  `"stop-device-sources"`, the remaining rollback steps still run, and the original
  startup error is re-thrown

#### Scenario: A rolled-back engine is restartable

- **WHEN** startup fails, rolls back, and `start()` is called again
- **THEN** the second start runs the full startup sequence instead of reporting that
  the engine is already started

### Requirement: Shutdown Sequence (stop())

Shutdown MUST run through one ordered teardown sequence declared once and shared
with startup rollback; startup rollback MUST skip the graceful-only persistence
steps. A stopped source MUST cancel its poll timers and release its subscriptions.
Each step MUST be isolated: a failure MUST be caught and logged with the step label
and MUST NOT prevent later steps. After all steps, `started` MUST be reset to
`false`. `stop()` MUST be idempotent.

#### Scenario: Shutdown steps run in order

- **WHEN** `stop()` runs
- **THEN** it unmarks the engine as started on the HTTP server, stops every
  automation as one step through `AutomationManager.stopAll()` (ordering inside
  `stopAll()` is owned by the automations capability), stops all cron jobs, stops the
  energy aggregator's sampling timer, stops the device sources, calls `onStop()` on
  all `ServicePlugin` instances, saves the device registry when persistence is
  enabled, stops the device registry, flushes pending state when persistence is
  enabled, flushes pending device-state writes when persistence is enabled,
  disconnects MQTT, and stops the HTTP server — in that order

#### Scenario: Device sources stop after automations and before services

- **WHEN** `stop()` reaches the device-source step
- **THEN** every automation's `onStop()` has run and the service plugins and device
  registry are still running, so a final device command is still deliverable

#### Scenario: A failing teardown step does not block the rest

- **WHEN** `stop()` runs and `stateManager.flush()` rejects
- **THEN** the failure is logged as `"Shutdown step failed"` with the step label
  `"save-state"`, MQTT is still disconnected, the HTTP server is still stopped, and
  `started` is reset to `false`

#### Scenario: A pending state flush precedes MQTT disconnect

- **WHEN** `stop()` runs and `stateManager.flush()` settles
- **THEN** the flush completes before `mqtt.disconnect()` is called, so a pending
  coalesced write is not lost by disconnecting first

#### Scenario: Stop remains idempotent

- **WHEN** `stop()` is called and the engine was never started
- **THEN** it returns without side effects

#### Scenario: Poll timers do not survive shutdown

- **WHEN** the engine stops while a polled source has a refresh scheduled
- **THEN** the timer is cancelled and no further refresh occurs

#### Scenario: A final command is still deliverable

- **WHEN** an automation issues a device command from its `onStop()`
- **THEN** the source is still running and the command is dispatched

### Requirement: Service Resolution

The system MUST support three service registration patterns:

1. **Direct instance**: `services: { shelly: myShellyInstance }`
2. **Factory function**: `services: { shelly: (http, logger) => new ShellyService(http, logger) }`
3. **HomeKit-specific factory**: `services: { homekit: (ctx) => new HomekitService(...) }`

Factory functions receive the engine's shared `HttpClient` and a child `Logger`. HomeKit's factory instead receives a single `HomekitServiceContext` object.

The HomeKit context MUST NOT carry Zigbee-specific or transport-specific members
once HomeKit consumes the shared device sources. It receives the aggregate device
accessor in place of `deviceRegistry`, `mqtt`, and `shelly`, alongside `http` and
`logger`. HomeKit narrows the shared descriptors to HAP characteristics at its own
boundary and holds no accessory source of its own.

Device sources are not services and MUST NOT be registered in the
`ServiceRegistry`. They are constructed by the engine over the services and the
registry, and are reached through the aggregate accessor. Registering them as
services would make the source layer resolvable before the services it is built
over exist.

#### Scenario: HomeKit receives the shared accessor

- **WHEN** a HomeKit factory is invoked
- **THEN** its context exposes the aggregate device accessor and no
  `deviceRegistry`, `mqtt`, or `shelly` member

#### Scenario: Sources are not service keys

- **WHEN** the service registry is enumerated on a running engine
- **THEN** no device source appears among the registered services

### Requirement: Custom Services

The system MUST accept arbitrary service keys beyond the well-known set (`notifications`, `weather`, `shelly`, `nanoleaf`, `homekit`, `metrics`). Custom keys are resolved identically (instance or factory) and registered in the `ServiceRegistry`.

Custom device sources are out of scope for this change. The set of sources is
fixed at Zigbee, Shelly, Nanoleaf, and configured state toggles, and there is no
supported way for a consumer to supply an additional one. The `DeviceSource`
interface is exported so that the shape is inspectable and testable, not as a
registration point.

#### Scenario: No source registration point is offered

- **WHEN** a consumer supplies a custom object implementing `DeviceSource`
- **THEN** there is no engine option that adopts it, and the aggregate accessor
  spans only the four built-in sources

### Requirement: Configuration Merging

The system MUST merge `options.config` on top of environment-derived config, with deep merge for `options.config.mqtt`.

#### Scenario: Options override environment config

- **WHEN** `createEngine()` is called with `options.config`
- **THEN** it is merged over the environment-derived config, with
  `options.config.mqtt` merged deeply so unspecified MQTT fields keep their
  environment values

### Requirement: Logger Creation

The system MUST create a default logger when no `options.logger` is provided:
- Production (`NODE_ENV=production`): raw JSON to stdout
- Development: pretty-printed via `pino-pretty`
- Both: multistream to stdout + `LogBuffer` (2500 entries)

The system MUST additionally construct a second logger writing to stdout only,
bypassing the `LogBuffer`, at the same level and with the same formatting choice.
It MUST be built as an independent pino instance, since a child of the primary
logger inherits the buffer stream and cannot omit it.

This logger MUST be constructed even when `options.logger` is supplied, so that
the event stream's delivery path has a non-buffered destination regardless of how
the primary logger was obtained. When a caller supplies a logger, the engine
cannot know whether it writes to the `LogBuffer`, and must assume it does.

It MUST be injected into the realtime event stream and used only on its delivery
path, as specified under the `logging` capability.

#### Scenario: The second logger exists with a supplied logger

- **WHEN** `createEngine()` is given an `options.logger`
- **THEN** a separate stdout-only logger is still constructed and handed to the
  event stream

#### Scenario: Writing to it leaves the buffer untouched

- **WHEN** a message is written through the stdout-only logger
- **THEN** the `LogBuffer` contains no corresponding entry
