# trigger-teardown Specification

## Purpose

TBD - created by archiving change replace-trigger-teardown-maps. Update Purpose after archive.

## Requirements

### Requirement: Single Per-Automation Cleanup List

`AutomationManager` MUST track trigger teardown in one private
`cleanups: Map<Automation, (() => void)[]>` field. The six parallel fields
`mqttHandlers`, `stateHandlers`, `webhookPaths`, `deviceStateHandlers`,
`deviceJoinedHandlers`, and `deviceLeftHandlers` MUST NOT exist.

#### Scenario: The six parallel teardown maps are absent

- **WHEN** `packages/core/src/automation-manager.ts` is inspected
- **THEN** it declares no `mqttHandlers`, `stateHandlers`, `webhookPaths`,
  `deviceStateHandlers`, `deviceJoinedHandlers`, or `deviceLeftHandlers` field,
  and declares a single `cleanups` map keyed by `Automation`

#### Scenario: Each wired trigger contributes one cleanup closure

- **WHEN** an automation with several trigger types is registered
- **THEN** its `cleanups` entry is an array holding one closure for each
  successfully wired trigger, and after it is unwired the map entry is deleted

### Requirement: Cleanup Closures Release The Exact Registration

For each successful registration, `wireAndStart()` MUST push a closure that calls the
matching release method with the registration's exact arguments: MQTT
`unsubscribe(topic, handler)`, cron removal for the automation, state
`offChange(key, handler)`, webhook `removeWebhook(path)`, and device-registry
`offDeviceStateChange(friendlyName, handler)`, `offDeviceAdded(handler)`, or
`offDeviceRemoved(handler)`.

#### Scenario: MQTT and state listeners are released with matching identity

- **WHEN** an automation with `mqtt` and `state` triggers is unwired
- **THEN** `mqtt.unsubscribe` receives the registered topic and exact handler,
  and `stateManager.offChange` receives the registered key and exact handler

#### Scenario: Webhook routes are removed through the captured server

- **WHEN** an automation with a `webhook` trigger was wired while `httpServer`
  was present and is later unwired
- **THEN** `httpServer.removeWebhook` is called once with that trigger's path

#### Scenario: Device listeners are released with matching identity

- **WHEN** an automation with `device_state`, `device_joined`, and
  `device_left` triggers is unwired
- **THEN** `offDeviceStateChange` receives the friendly name and exact registered
  state handler, and `offDeviceAdded` and `offDeviceRemoved` each receive the exact
  registered handler

#### Scenario: Cron cleanup preserves job ids and prefix removal

- **WHEN** an automation with cron triggers is registered and then unwired
- **THEN** each job is scheduled with id `${automation.name}:cron:${i}` and
  teardown calls `cron.removeByPrefix(`${automation.name}:`)`

### Requirement: Missing Dependencies Skip Wiring And Add No Cleanup

A trigger whose dependency is absent MUST keep logging its existing warning and MUST NOT
register anything or push a cleanup closure. A nullable dependency MUST be captured in a
non-null local before a closure closes over it.

#### Scenario: Skipped triggers contribute no teardown

- **WHEN** an automation with a `webhook` trigger is registered with `httpServer`
  null, or with device triggers when `deviceRegistry` is null
- **THEN** the existing skipped-trigger warnings are logged, the trigger is not
  registered, its cleanup closure is absent, and `stopAll()` calls no missing
  dependency's release method

#### Scenario: A skipped trigger does not call a null dependency

- **WHEN** an automation with only skipped device triggers is stopped
- **THEN** no device-registry `off*` method is called and no error is thrown

### Requirement: One Teardown Order Runs Cleanups Before onStop

`unwireAndStop()` MUST run every stored cleanup closure, delete the automation's entry,
and then invoke `automation.onStop()` exactly once. A rejecting `onStop()` MUST be logged
with the existing message and swallowed. When `wireAndStart()` fails in `onStart()`, it
MUST run this same teardown for everything wired so far and rethrow.

#### Scenario: Cleanups run before onStop exactly once

- **WHEN** `stop()`, `stopAll()`, or `start()` failure unwires an automation
- **THEN** all its cleanup closures run before `onStop()`, `onStop()` is called
  exactly once, and an `onStop()` rejection is logged without preventing completion

#### Scenario: Failed onStart unwinds partial wiring

- **WHEN** `onStart()` throws after several triggers were wired
- **THEN** every closure wired so far runs, `onStop()` is called once, the map entry
  is deleted, and the error is rethrown to the registration or start caller

#### Scenario: Disable and enable cycles rewrite cleanups

- **WHEN** an automation is stopped and started again from its retained source
- **THEN** the old cleanups are consumed and deleted, a fresh instance's triggers are
  wired with new closures, and a later stop releases only the new registrations

### Requirement: Webhook Conflict Uses Active Records

`assertNoWebhookConflict()` MUST derive claimed webhook paths from records whose
`instance` is non-null, excluding the automation being started, by scanning each
record's cached `triggers` for `type === "webhook"`. It MUST preserve the exact
duplicate-path error text and MUST be a no-op when the HTTP server is absent.

#### Scenario: Active automation's webhook path conflicts on start

- **WHEN** an automation is started whose webhook path is declared by another
  active record
- **THEN** `start()` returns an error with the existing text naming the path and
  owner, no webhook route is registered for the new automation, and the existing
  route is untouched

#### Scenario: A disabled record does not claim a path

- **WHEN** an automation is stopped and another automation registers the same
  webhook path
- **THEN** the other automation's route registers successfully because the stopped
  record has `instance === null`

#### Scenario: Conflict checking is inert without the HTTP server

- **WHEN** `httpServer` is null and two automations declare the same webhook path
- **THEN** each webhook trigger is skipped with its warning and no webhook-conflict
  error is raised

### Requirement: Existing Surface And Formats Are Preserved

The refactor MUST NOT change public methods or exports, cron job ids, skipped-trigger
warning text, duplicate-webhook error text, or existing log lines, and MUST NOT add a
shared contract, dependency edge, or dependency.

#### Scenario: Existing lifecycle suites pass unchanged

- **WHEN** `bun test packages/core/tests/automation-manager.test.ts
  packages/core/tests/device-triggers.test.ts
  packages/core/tests/engine.test.ts --conditions=development` runs
- **THEN** every existing test passes without modification

#### Scenario: The workspace gate passes

- **WHEN** `bun run typecheck && bun run check:ci && bun run test` runs after the
  change
- **THEN** typecheck, Biome, both guard scripts, and the workspace test suite pass,
  and `packages/core/src/index.ts` plus `scripts/contract-inventory.json` are
  unchanged
