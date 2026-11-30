## MODIFIED Requirements

### Requirement: Startup Sequence (start())

The system MUST execute startup in the fixed order stated in the scenarios below:
plugin routes mount before the HTTP server listens, and the engine is marked
started only after engine readiness has been notified. Device sources MUST start
before automation discovery. A device source whose backing service is absent, or
which throws while starting, MUST be logged and omitted rather than failing
startup. Any startup failure MUST roll back best-effort and re-throw. The context
MUST carry a `deviceSourcesStarted` signal, absent outside the engine.

#### Scenario: Startup steps run in order

- **WHEN** the engine starts
- **THEN** it warns about an empty `HTTP_TOKEN`, sets the HTTP server references,
  mounts plugin routes, listens, loads persisted state, loads the device registry,
  calls `onStart()`, connects MQTT, starts the device registry, starts the device
  sources, discovers automations, notifies plugins of engine readiness, and marks
  the engine started — in that order

#### Scenario: Routes mount before the server listens

- **WHEN** a service plugin mounts routes
- **THEN** it does so before the HTTP server listens and before its `onStart()`
  runs, so the plugin MUST obtain its logger in `onStart()` and read it lazily in
  its handlers

#### Scenario: Outside the engine no signal is supplied

- **WHEN** a service runs standalone, outside `createEngine()`
- **THEN** its context carries no `deviceSourcesStarted` signal

The system MUST roll back (best-effort cleanup) on any startup failure and re-throw the error. Rollback MUST stop any device source that was started.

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
