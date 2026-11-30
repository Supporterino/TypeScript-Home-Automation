## MODIFIED Requirements

### Requirement: ServicePlugin Lifecycle

The registry MUST own the `ServicePlugin` lifecycle hooks. Every hook MUST run
under a per-plugin timeout with a child logger named for the plugin; an error or
timeout in one plugin MUST be logged and isolated so it cannot prevent the others
from running. Plugins MUST be stopped in reverse registration order, and
`notifyEngineReady()` MUST notify each plugin at most once per successful `start()`,
documented as a prompt-return contract.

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
