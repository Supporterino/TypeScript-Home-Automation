## MODIFIED Requirements

### Requirement: Configuration

The `HomekitService` MUST be constructed as
`new HomekitService(logger, devices, options, visibility)` — the shared aggregate
device accessor and the persisted device-visibility store, never a device-family
service — and the factory form MUST receive `http`, `logger`, `devices`, and
`deviceVisibility`. State toggles MUST remain engine-level configuration:
supplying `stateToggles` MUST throw an error naming the engine-level location, and
`pollIntervalMs` MUST be accepted with no effect. Options and defaults are listed
below.

#### Scenario: Options and their defaults

- **WHEN** a `HomekitService` is constructed
- **THEN** it accepts `pinCode` (required, `"XXX-XX-XXX"`), `persistPath`
  (`"./homekit-persist"`), `bridgeName` (`"TS-Home-Automation"`), `port` (47128),
  `username` (`"CC:22:3D:E3:CE:F8"`), `bind`, `readyTimeoutMs` (20000),
  `accessoryRetentionDays` (30; `0` disables pruning), `pollIntervalMs`
  (deprecated), and `stateToggles` (rejected)

#### Scenario: Factory receives a context object

- **WHEN** the engine resolves a function-form `homekit` service
- **THEN** it invokes the factory with a single context object containing `http`,
  `logger`, `devices`, and `deviceVisibility`

#### Scenario: Readiness and retention defaults

- **WHEN** `readyTimeoutMs` and `accessoryRetentionDays` are not provided
- **THEN** the bridge waits at most 20000 ms for source enumeration and prunes
  catalogued accessories only after 30 days of confirmed absence

#### Scenario: Poll interval defaults when unset

- **WHEN** `pollIntervalMs` is not provided
- **THEN** the bridge runs no poll loop of its own and each device source refreshes
  on its own configured interval

#### Scenario: State toggles default to empty

- **WHEN** no engine-level state toggles are configured
- **THEN** the shared state device source yields no devices and no toggle
  accessory is added to the bridge

#### Scenario: Legacy state toggle option is rejected

- **WHEN** `stateToggles` is supplied on `HomekitServiceOptions`
- **THEN** construction throws an error explaining that state toggles must be
  configured through `createEngine({ stateToggles })`

### Requirement: ServicePlugin Implementation

The service MUST implement `ServicePlugin` with `readonly serviceKey = "homekit"`,
and MUST split preparation from publication: `onStart()` prepares the bridge,
catalog, and accessory sources without publishing, `onEngineReady()` publishes
without delaying engine readiness, `onStop()` unpublishes, detaches listeners,
flushes the catalog, and clears accessories, and `registerRoutes()` mounts
`GET /api/homekit/status`.

#### Scenario: Hooks are split by responsibility

- **WHEN** the engine starts the HomeKit service
- **THEN** `onStart()` prepares the bridge without publishing, and
  `onEngineReady()` triggers publication without blocking engine readiness

### Requirement: Startup Behavior

`onStart()` MUST only prepare the bridge, `onEngineReady()` MUST publish it, and
`onStop()` MUST tear it down. Publication MUST NOT precede the engine's device
sources or their enumeration — both waits bounded by `readyTimeoutMs` — and
visible devices MUST be re-enumerated immediately before `bridge.publish()`. When
engine readiness is never signalled, a bounded fallback timer MUST still publish,
applying the same waits. A failed publication MUST tear down started sources, reset
`published`, and clear the bridge.

#### Scenario: Preparation steps run in order

- **WHEN** `onStart()` runs
- **THEN** it lazy-loads `hap-nodejs`, configures the HAP storage path, loads the
  accessory catalog, creates the `Bridge`, disables unused AID/IID purging,
  constructs the device-catalog source, seeds it from the catalog and the visible
  devices, and starts it — without calling `bridge.publish()`

#### Scenario: Publication steps run in order

- **WHEN** the engine-ready hook fires
- **THEN** publication waits for the `deviceSourcesStarted` signal and for source
  enumeration (each bounded by `readyTimeoutMs`), re-enumerates visible devices,
  calls `bridge.publish()` with pin code, port, and bridge category 2, and marks
  `published` true only after it resolves

#### Scenario: Sources start before publish

- **WHEN** the bridge is prepared and later published
- **THEN** every available source has been started before `bridge.publish()`
  resolves and `published` is set true

#### Scenario: Publication waits for enumeration

- **WHEN** `onEngineReady()` runs before a device source has completed its
  initial enumeration
- **THEN** publication waits for that source, adds the devices it yielded, and
  only then calls `bridge.publish()`

#### Scenario: Enumeration timeout still publishes

- **WHEN** an available source does not enumerate within `readyTimeoutMs`
- **THEN** the bridge publishes with the accessories it has, and the timeout is
  logged as a warning

#### Scenario: A source that failed to start does not delay publication

- **WHEN** a device source throws while starting, so it will never enumerate
- **THEN** publication waits only for sources that started, and the timeout
  warning does not name the source that failed

#### Scenario: Standalone fallback publishes

- **WHEN** `onEngineReady()` is never called
- **THEN** the bridge publishes after `readyTimeoutMs` with the accessory set
  available at that time

#### Scenario: The fallback does not publish ahead of the sources

- **WHEN** the fallback timer fires because the engine has not yet reached its
  engine-ready phase and a started source has not enumerated
- **THEN** publication waits for that source within the bounded window rather than
  publishing a partial accessory set

#### Scenario: Publication waits for the engine's device sources

- **WHEN** the context carries a `deviceSourcesStarted` signal that has not yet
  resolved and the fallback timer fires
- **THEN** publication waits for the signal, bounded by `readyTimeoutMs`, before
  enumerating and publishing

#### Scenario: Publish failure tears down started sources

- **WHEN** `bridge.publish()` throws or rejects after sources were started
- **THEN** each started source's `stop()` is called, `published` is `false`, the
  bridge is cleared, and no poll interval or registry listener remains active

### Requirement: Dynamic Device Management

When a device becomes available an accessory MUST be bridged for it, before or
after publication. When a device disappears from an enumeration its accessory MUST
stay bridged with its last-known state, because removal would destroy the user's
room, scenes, and automations. Reconciliation MUST be additive, re-adding a
reappearing device with the same UUID and AID without awaiting a state event. An
accessory MUST be removed only when the device is hidden or its entry is pruned.

#### Scenario: A transient enumeration gap does not unbridge an accessory

- **WHEN** a device is missing from one enumeration and present in the next
- **THEN** its accessory stays bridged throughout and the Home app does not see
  it disappear

#### Scenario: A reappearing accessory keeps its identifier

- **WHEN** a device reappears after an absence and its catalogued UUID is reused
- **THEN** the accessory is re-added without waiting for a state event and keeps
  the AID it had before the absence

#### Scenario: Hiding still removes the accessory

- **WHEN** a device is hidden through `DeviceVisibility`
- **THEN** its accessory is removed from the bridge promptly, as the explicit
  removal path

#### Scenario: Catalogue-pruned accessory is dropped after publication

- **WHEN** an accessory has been absent beyond `accessoryRetentionDays` while its
  source has enumerated in the current run
- **THEN** it is unbridged once publication completes and dropped from the catalog,
  and it is not restored or re-added on any later start

## ADDED Requirements

### Requirement: Accessory Identity Persistence

The bridge MUST treat accessory identity as durable state, so an accessory HomeKit
has seen never returns with a different `aid`: the persisted UUID MUST be reused on
every later run, unused AID/IID purging MUST be disabled, and catalogued accessories
MUST be restored before publication. The catalog MUST be written atomically, flushed
on shutdown, and pruned only when its source has enumerated in the current run and
the device has been absent beyond `accessoryRetentionDays`.

#### Scenario: A first-seen device keeps its frozen seed

- **WHEN** a device is bridged for the first time
- **THEN** its UUID is derived from the unchanged per-source seed and the derived
  UUID is what the catalog records

#### Scenario: The catalog persists what rebuilding needs

- **WHEN** an accessory is bridged
- **THEN** its catalog entry carries the qualified id, source, device id, display
  name, the capabilities needed to rebuild the HAP accessory, the accessory UUID,
  and the last time the device was observed

#### Scenario: Catalog writes are durable

- **WHEN** the catalog changes
- **THEN** the write is atomic and debounced, and a graceful shutdown flushes any
  pending write before the catalog is dropped

#### Scenario: AID survives an absence

- **WHEN** an accessory is bridged, its device is absent long enough to be
  removed from the live enumeration, and the device then returns
- **THEN** the accessory is re-added with the same UUID and the same AID

#### Scenario: Cold start with no live enumeration

- **WHEN** the engine starts and neither the device registry snapshot nor a live
  source enumeration is available before `readyTimeoutMs`
- **THEN** the bridge restores accessories from the catalog and publishes them
  before the timeout expires

#### Scenario: UUID is reused even if seed derivation changes

- **WHEN** a catalogued accessory's device is seen by a build whose seed
  derivation has changed
- **THEN** the persisted UUID is used and the accessory keeps its identity

#### Scenario: Unavailable source is never pruned

- **WHEN** a source is unavailable for the whole run
- **THEN** its catalog entries are retained regardless of `lastSeenAt`

### Requirement: Startup Diagnostics

The bridge MUST log, at startup and at publication, enough information to
distinguish a lost pairing or identifier cache from an accessory-identity problem,
and MUST never log the pairing PIN or keys. The required records are enumerated in
the scenarios below.

#### Scenario: Startup reports the persist path and HAP storage

- **WHEN** the service prepares the bridge
- **THEN** it logs the absolute `persistPath`, whether the `AccessoryInfo` and
  `IdentifierCache` files were found, and the paired-controller count when
  `AccessoryInfo` exists

#### Scenario: Publication reports counts and waits

- **WHEN** the bridge publishes
- **THEN** the record carries the accessory count, how many came from the catalog,
  the wait for the engine's device sources, and the enumeration wait

#### Scenario: Publication before the engine started its sources is diagnosable

- **WHEN** publication proceeds without the engine's device-sources signal having
  resolved
- **THEN** a warning is logged carrying the elapsed wait and the bound

#### Scenario: Missing HAP storage is diagnosable

- **WHEN** the service starts with an empty `persistPath` while a catalog exists
- **THEN** it warns that HAP storage appears to have been lost and names the
  absolute persist path

#### Scenario: Enumeration timeout is diagnosable

- **WHEN** publication proceeds before every source has enumerated
- **THEN** the log entry names the pending sources, the elapsed wait, and the
  accessory count at publication
