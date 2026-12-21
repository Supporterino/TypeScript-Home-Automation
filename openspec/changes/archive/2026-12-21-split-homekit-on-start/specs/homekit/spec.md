## ADDED Requirements

### Requirement: Startup Orchestration Decomposition

`HomekitService.onStart()` MUST remain a short orchestration that delegates, in
order, to focused private steps: lazy `hap-nodejs` loading (crypto polyfill first;
log and return early on failure); bridge preparation (storage path, catalog load,
diagnostics, bridge creation, `disableUnusedIDPurge()`, publish target); catalog
source startup; and arming the unref'd fallback timer. Existing logs, fields,
gates, and behaviour MUST be preserved.

#### Scenario: Startup steps run in the preserved order

- **WHEN** `onStart()` is called and `hap-nodejs` loads
- **THEN** it imports the crypto polyfill before `hap-nodejs`, resets flags and
  phase signals, configures HAP storage, loads the catalog, runs startup
  diagnostics, creates the bridge and disables unused ID purging, starts the
  catalog source, arms the fallback timer, and only then logs the prepared message
- **AND** it never calls `bridge.publish()`

#### Scenario: HAP load failure returns before preparing anything

- **WHEN** the dynamic import of `hap-nodejs` rejects
- **THEN** the error `hap-nodejs failed to load — HomeKit bridge cannot start.` is
  logged with the failure and `onStart()` returns without configuring storage,
  loading the catalog, creating a bridge, starting sources, or arming the
  fallback timer

#### Scenario: Bridge preparation stops before publication

- **WHEN** the preparation step runs with a resolved `persistPath` and `username`
- **THEN** it sets the custom HAP storage path, loads the accessory catalog and
  records its restored qualified ids, logs startup diagnostics before constructing
  the bridge, creates the `Bridge` with the configured name and the UUID seeded
  from `username`, disables unused ID purging, and records `{ username, port }` as
  the publish target

#### Scenario: Catalog source starts through the service sink

- **WHEN** the catalog-source step runs
- **THEN** it builds the device-catalog source, stores it as `catalogSource` and
  the sole entry in `sources`, and starts it with the service's accessory sink

#### Scenario: Fallback timer branches on the readiness signal

- **WHEN** the fallback-timer step arms the timer
- **THEN** the timer is `unref()`'d and, on firing, warns with `Engine readiness
  was never signalled — publishing the HomeKit bridge on the fallback timer` when
  `deviceSourcesStarted` is set, or logs info with `No engine readiness signal is
  configured — publishing the HomeKit bridge on the fallback timer` when it is
  absent, before scheduling publication
