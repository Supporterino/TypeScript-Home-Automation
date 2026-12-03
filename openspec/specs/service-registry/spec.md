# Service Registry

## Purpose

A type-safe key-value registry for optional services, with three retrieval styles and built-in `ServicePlugin` lifecycle management. Services are registered by string key and retrieved generically, enabling automations to access device services (Shelly, Nanoleaf), utility services (notifications, weather), and custom services.

## Requirements

### Requirement: Registration

`register<T>(key, service)` MUST:
- Store the service in an internal `Map<string, unknown>`
- Replace any previously registered service with the same key
- Log a debug message

#### Scenario: Registration stores and replaces

- **WHEN** `register(key, service)` is called
- **THEN** the service is stored in the map, replacing any previous value for
  that key, and a debug message is logged

### Requirement: Retrieval — Three Styles

The registry MUST offer three retrieval styles so a caller can choose between nullable, asserted, and callback access.

#### 1. `get<T>(key): T | null`

Nullable lookup. Returns the service if registered, `null` otherwise. The caller handles the absent case.

```ts
const shelly = this.services.get<ShellyService>("shelly");
if (shelly) await shelly.turnOn("plug");
```

#### 2. `getOrThrow<T>(key): T`

Asserts presence. Returns the service if registered, throws `Error` with a descriptive message if not. The return type is `T` (non-nullable) — no null-check needed.

```ts
const shelly = this.services.getOrThrow<ShellyService>("shelly");
await shelly.turnOn("plug");
```

#### 3. `use<T, R>(key, fn): R | undefined`

Callback wrapper. Calls `fn(service)` if the service is registered, returns `undefined` otherwise. Best for fire-and-forget one-liners.

```ts
await this.services.use<ShellyService>("shelly", (s) => s.turnOff("tv_plug"));
```

### Requirement: Query Methods

- `has(key): boolean` — Returns whether a service is registered
- `keys(): string[]` — Returns all registered service keys

#### Scenario: Presence and keys are readable

- **WHEN** `has(key)` or `keys()` is called
- **THEN** it reports whether the key is registered or returns every
  registered key

### Requirement: ServicePlugin Lifecycle

The registry MUST own the `ServicePlugin` lifecycle hooks. Every async hook —
`onStart`, `onEngineReady`, `onStop` — MUST run under a per-plugin timeout, logging
under `{ service: serviceKey }`, and an error or timeout in one plugin MUST be
logged and isolated so it cannot prevent the others from running. Plugins MUST be
stopped in reverse registration order, and `notifyEngineReady()` MUST notify each
plugin at most once per successful `start()`, documented as a prompt-return
contract.

#### `startAll(context: CoreContext): Promise<void>`

Calls `onStart` on every plugin, under the per-plugin timeout and child logger.

#### `notifyEngineReady(context: CoreContext): Promise<void>`

Calls `onEngineReady` on every plugin that defines it, once per successful
`start()`, after device sources have started and automations registered.

#### `stopAll(): Promise<void>`

Calls `onStop` on every plugin in reverse registration order, under the per-plugin
timeout and child logger.

#### `mountRoutes(app: Hono): void`

Calls `registerRoutes` on every plugin that defines it.

#### Scenario: startAll starts each plugin under a timeout

- **WHEN** `startAll()` runs
- **THEN** each plugin that defines `onStart` is called once with a child logger
  carrying `{ service: serviceKey }`, the start is logged before the call and any
  error after, and a plugin that does not settle within the per-plugin timeout is
  logged as a timeout error before the registry continues

#### Scenario: notifyEngineReady notifies each plugin once

- **WHEN** `notifyEngineReady()` runs
- **THEN** each plugin that defines `onEngineReady` is called once with a child
  logger carrying `{ service: serviceKey }`, the notification is logged before the
  call and any error after, and a caller that never settles is logged as a timeout
  error before the registry continues

#### Scenario: stopAll stops each plugin under a timeout

- **WHEN** `stopAll()` runs
- **THEN** each plugin that defines `onStop` is called once with its lifecycle
  timeout, the stop is logged before the call and any error after, and an error or
  timeout in one plugin does not prevent the remaining plugins from stopping

#### Scenario: mountRoutes isolates plugin errors

- **WHEN** `mountRoutes()` runs and one plugin's `registerRoutes` throws
- **THEN** the error is logged and every other plugin's routes are still mounted

#### Scenario: A hanging plugin does not block others

- **WHEN** one plugin's `onStart`, `onEngineReady`, or `onStop` never settles
- **THEN** after the per-plugin timeout the registry logs a timeout error and
  proceeds to the remaining plugins or hook phases

#### Scenario: Plugins stop in reverse start order

- **WHEN** `stopAll()` runs after multiple plugins were started
- **THEN** plugins are stopped in the reverse of their registration order

#### Scenario: Only plugins that implement the hook are notified

- **WHEN** `notifyEngineReady()` runs and some plugins do not define
  `onEngineReady`
- **THEN** those plugins are skipped without error and every plugin that does
  define it is called once

#### Scenario: A slow engine-ready hook does not fail startup

- **WHEN** a plugin's `onEngineReady()` rejects or times out
- **THEN** the failure is logged and the engine remains started

### Requirement: Logger Injection

The engine MUST call `setLogger(logger)` on the registry after construction, providing a `{ service: "services" }` scoped child logger.

#### Scenario: The registry logs under its own scope

- **WHEN** the engine constructs the registry
- **THEN** it calls `setLogger()` with a `{ service: "services" }` child
  logger

### Requirement: Well-Known Keys

The system recognizes these conventional service keys:
- `"notifications"` — `NotificationService`
- `"weather"` — `WeatherService`
- `"shelly"` — `ShellyService`
- `"nanoleaf"` — `NanoleafService`
- `"homekit"` — `HomekitService`
- `"metrics"` — `PrometheusMetricsService`

Custom keys are fully supported. Any string key not in the well-known set is treated identically.

#### Scenario: Conventional keys are ordinary keys

- **WHEN** a service is registered under `notifications`, `weather`, `shelly`,
  `nanoleaf`, `homekit`, or `metrics`
- **THEN** it is retrievable by that key, and any other string key is treated
  identically
