## MODIFIED Requirements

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
