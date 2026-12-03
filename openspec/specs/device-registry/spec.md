# Device Registry

## Purpose

Discovers Zigbee2MQTT devices, tracks their live state, and exposes device metadata and state change events to automations. Enabled via `DEVICE_REGISTRY_ENABLED=true`. When disabled, `deviceRegistry` is `null` throughout the engine.

## Requirements

### Requirement: Lifecycle

The registry MUST follow a strict lifecycle:

1. **`load()`** — Restore persisted data (if enabled). Called after state load, before `start()`.
2. **`start()`** — Subscribe to bridge topics. Called after MQTT connects.
3. **`stop()`** — Unsubscribe all topics, clear internal state. Called during shutdown.
4. **`save()`** — Persist device list and state. Called before shutdown.

#### Scenario: The registry is restored before it subscribes

- **WHEN** the engine starts with persistence enabled
- **THEN** `load()` runs before `start()`, and `start()` subscribes to the bridge
  topics only after the persisted snapshot is applied

#### Scenario: Shutdown persists before it stops

- **WHEN** the engine shuts down with persistence enabled
- **THEN** `save()` runs before `stop()`, and `stop()` unsubscribes every tracked
  device topic and clears the in-memory device and state lists

### Requirement: Bridge Topics

The system MUST subscribe to three Zigbee2MQTT bridge topics:

**`{prefix}/bridge/devices`** (retained)
- Contains the full device list as `ZigbeeDevice[]`
- On receipt, diff against current registry: add new devices, update existing, remove missing
- Coordinator devices are excluded

**`{prefix}/bridge/groups`** (retained)
- Contains the full group list, each group carrying a numeric identifier, a
  friendly name, and its members
- On receipt, diff against the currently tracked groups: add new groups, update
  existing, remove missing
- A payload that is not a list, or an entry that cannot be identified, MUST be
  skipped with a warning rather than aborting the update or throwing

**`{prefix}/bridge/event`**
- Contains join/leave events as `BridgeEventPayload`
- Before dereferencing event fields, the system MUST validate that the payload has a `data` object; a malformed event lacking `data` (or a usable `friendly_name`) MUST be skipped with a warning rather than throwing
- On `device_joined` or `device_leave`: request a fresh `bridge/devices` publish via `{prefix}/bridge/request/devices`

#### Scenario: Malformed bridge event is skipped, not fatal

- **WHEN** a `bridge/event` message arrives without a `data` field
- **THEN** the system logs a warning and skips the event without throwing, and the MQTT message handler continues to function

#### Scenario: The group list is tracked

- **WHEN** a `bridge/groups` message arrives with a list of groups
- **THEN** each identifiable group is tracked, and any previously tracked group
  absent from the list is removed

#### Scenario: Malformed group payload is skipped, not fatal

- **WHEN** a `bridge/groups` message arrives whose payload is not a list
- **THEN** the system logs a warning, leaves the tracked groups unchanged, and does
  not throw

### Requirement: Per-Device State Tracking

For each tracked device, the system MUST:
1. Subscribe to `{prefix}/{friendly_name}` (the device's state topic)
2. Only when the incoming payload is a non-null object, **merge** it into the previous state: `next = { ...prev, ...payload }`; a non-object payload (e.g. a bare availability string such as `"online"`, a number, or `null`) MUST be ignored (debug-logged) rather than spread into state
3. Notify registered `DeviceStateChangeHandler` listeners with `(next, prev)`

State merging mirrors Zigbee2MQTT behavior — partial updates (e.g., only `brightness`) don't lose other properties.

#### Scenario: Object payload merges into state

- **WHEN** a device publishes a partial JSON object (e.g. `{ "brightness": 128 }`)
- **THEN** it is merged into the previous state and listeners are notified

#### Scenario: Non-object payload does not corrupt state

- **WHEN** a device topic receives a non-object payload (e.g. the string `"online"`)
- **THEN** the payload is ignored (debug-logged) and the existing device state is left unchanged

### Requirement: Device List Management

The registry MUST expose its tracked devices to consumers:

**`getDevices(): ZigbeeDevice[]`** — All tracked non-coordinator devices

**`getDevice(friendlyName): ZigbeeDevice | undefined`** — Single device by friendly name

**`hasDevice(friendlyName): boolean`** — Whether a device is tracked

#### Scenario: Tracked devices are listed

- **WHEN** a consumer calls `getDevices()`
- **THEN** every tracked non-coordinator device is returned

#### Scenario: A single device is looked up by name

- **WHEN** a consumer calls `getDevice(name)` or `hasDevice(name)`
- **THEN** the matching device is returned, or `undefined`/`false` when no tracked
  device has that `friendly_name`

### Requirement: State Query

The registry MUST expose the last-known merged state for a device:

**`getDeviceState(friendlyName): Record<string, unknown> | undefined`** — Last-known merged state

#### Scenario: Last-known state is readable

- **WHEN** a consumer calls `getDeviceState(friendlyName)`
- **THEN** the last merged state is returned, or `undefined` when no state has been
  received for that device

### Requirement: Event Listeners

The system MUST support three listener types:

#### Device State Change
```ts
type DeviceStateChangeHandler = (state: Record<string, unknown>, prev: Record<string, unknown> | undefined) => void;
```
- `onDeviceStateChange(friendlyName, handler)` — Register
- `offDeviceStateChange(friendlyName, handler)` — Remove

#### Device Added
```ts
type DeviceAddedHandler = (device: ZigbeeDevice) => void;
```
- `onDeviceAdded(handler)` — Register (fires for every device when it appears)
- `offDeviceAdded(handler)` — Remove

#### Device Removed
```ts
type DeviceRemovedHandler = (device: ZigbeeDevice) => void;
```
- `onDeviceRemoved(handler)` — Register (fires when a device disappears)
- `offDeviceRemoved(handler)` — Remove

### Requirement: Nice Names

The system MUST support human-readable device names via `DeviceNiceNames`:

```ts
interface DeviceNiceNames {
  devices?: Record<string, string>;       // Explicit per-device mappings
  transform?: (friendlyName: string) => string;  // Global fallback transform
}
```

`getNiceName(friendlyName): string` resolves in order:
1. Explicit `devices` entry
2. `transform(friendlyName)` result
3. Raw `friendly_name` as-is

#### Scenario: An explicit mapping wins

- **WHEN** `devices` contains an entry for the friendly name
- **THEN** `getNiceName()` returns that entry

#### Scenario: The transform is the fallback

- **WHEN** no explicit entry exists and `transform` is configured
- **THEN** `getNiceName()` returns the transform's result

#### Scenario: The raw name is the last resort

- **WHEN** neither an explicit entry nor a transform applies
- **THEN** `getNiceName()` returns the raw `friendly_name`

### Requirement: Persistence

When `persist` is enabled, `load()` MUST restore the device list, groups, and state from
`filePath`, and `save()` MUST persist them back. Both MUST delegate to the shared
`JsonFileStore` while the registry keeps the `{ devices, states, groups }` snapshot shape
and its per-entry guards. `save()` MUST stay explicit and un-debounced. Persisted data is
a cold-start seed, so live MQTT data always wins.

#### Scenario: Groups are written and restored with devices

- **WHEN** persistence is enabled and the engine restarts
- **THEN** the device list, the group list, and the tracked state are all restored

#### Scenario: An older snapshot without groups still loads

- **WHEN** a snapshot written before groups were persisted is loaded
- **THEN** the devices and state are restored, no groups are restored, and no error
  is raised

#### Scenario: Published data overwrites the restored snapshot

- **WHEN** the bridge publishes device and group lists after a restore
- **THEN** the published lists replace the restored ones

#### Scenario: Missing snapshot starts empty

- **WHEN** no persisted registry file exists
- **THEN** `load()` resolves without error and the registry starts empty

#### Scenario: Persistence defaults are unchanged

- **WHEN** the registry is constructed without persistence options
- **THEN** `persist` stays true, so `save()` writes to `./device-registry.json` with the
  `"device registry"` label

#### Scenario: Persistence is disabled

- **WHEN** `persist` is false and `load()` or `save()` is called
- **THEN** no file is read or written and the registry keeps its in-memory state

#### Scenario: Registry persistence delegates to the shared store

- **WHEN** the registry module is inspected
- **THEN** it constructs a `JsonFileStore` for loading and saving and contains no direct
  call to `readJsonWithBackup`, `writeJsonAtomically`, `mkdir`, or `dirname`

#### Scenario: Persistence log messages are unchanged

- **WHEN** a save succeeds or fails and when entries are skipped or restored
- **THEN** the registry emits `Device registry persisted to disk` at info with
  `devices`, `states`, `groups`, and `file`, `Failed to persist device registry` at
  error with `err` and `file`, and the existing skip and restore messages

### Requirement: Durable Snapshot Writes

The registry MUST write its snapshot through the shared `JsonFileStore`: serialize to a
temporary file, flush it, preserve the previous snapshot as `filePath` + `.bak`, and
atomically rename over `filePath`. A failed or interrupted write MUST leave the primary
as a complete previous or new snapshot. Concurrent `save()` calls MUST be serialized; a
failed save MUST be logged without stopping shutdown.

#### Scenario: An interrupted write leaves the previous snapshot intact

- **WHEN** the process is interrupted after the temporary file is written but
  before the atomic rename completes
- **THEN** `filePath` still contains the previous complete snapshot
- **AND** the next load parses it successfully

#### Scenario: The previous snapshot is preserved as a backup

- **WHEN** a snapshot is saved over an existing file
- **THEN** the previous complete file is available at `filePath` + `.bak`
- **AND** the new snapshot is readable at `filePath`

#### Scenario: An unserializable entry is skipped

- **WHEN** one device, state, or group entry cannot be serialized
- **THEN** that entry is logged and omitted
- **AND** the snapshot is still written with every other entry

#### Scenario: A failed save is non-fatal

- **WHEN** the snapshot cannot be written
- **THEN** the failure is logged
- **AND** the engine continues its shutdown sequence

#### Scenario: Concurrent saves produce complete snapshots

- **WHEN** two `save()` calls are issued without awaiting the first
- **THEN** at most one write is in flight, both promises resolve, the primary holds the
  latest complete snapshot, `.bak` holds the previous complete snapshot, and no
  `<filePath>.tmp` remains

### Requirement: Snapshot Corruption Recovery

On load, the registry MUST treat an unparseable or structurally invalid primary
snapshot as recoverable. It MUST log the failure, attempt to restore the same
snapshot from `filePath` + `.bak`, and MUST NOT throw. If neither file can be
used, the registry MUST start empty and log the failure. The success log MUST
identify which file was used. Structurally invalid entries within an otherwise
usable snapshot MUST be skipped with a warning rather than rejecting the whole
snapshot.

#### Scenario: A corrupt primary is recovered from the backup

- **WHEN** `filePath` is corrupt and `filePath` + `.bak` holds a valid snapshot
- **THEN** the registry restores devices, states, and groups from the backup
- **AND** it logs the corruption and the backup path
- **AND** it does not throw

#### Scenario: Corrupt primary and unusable backup start empty

- **WHEN** `filePath` is corrupt and `filePath` + `.bak` is missing or corrupt
- **THEN** the registry starts empty
- **AND** it logs both failures
- **AND** the engine continues starting

#### Scenario: Malformed entries are skipped

- **WHEN** a usable snapshot contains a device, state, or group entry that does
  not match the expected structure
- **THEN** that entry is logged and skipped
- **AND** the remaining entries are restored

### Requirement: Error Handling

The system MUST:
- Validate incoming payloads (array check, object check, friendly_name type check)
- Skip malformed entries with a warning
- Catch and log errors from listener callbacks — one failing listener does not affect others
- Log error on persistence failures, continue running

#### Scenario: A malformed payload is skipped

- **WHEN** a bridge payload is not the expected array or object shape
- **THEN** the registry logs a warning and leaves its current data unchanged

#### Scenario: A failing listener does not affect the others

- **WHEN** one registered device or state listener throws
- **THEN** the error is logged and the remaining listeners still run

#### Scenario: A persistence failure does not stop the engine

- **WHEN** a snapshot cannot be written or read
- **THEN** the failure is logged and the engine continues running or shutting down

### Requirement: Disabled Mode

When `DEVICE_REGISTRY_ENABLED=false` the system MUST NOT create a registry:
- No `DeviceRegistry` is created
- `engine.deviceRegistry` is `null`
- `automationContext.deviceRegistry` is `null`
- Device-related triggers (`device_state`, `device_joined`, `device_left`) warn and skip registration

#### Scenario: The registry is absent when disabled

- **WHEN** `DEVICE_REGISTRY_ENABLED=false`
- **THEN** no `DeviceRegistry` is constructed and both `engine.deviceRegistry` and
  `automationContext.deviceRegistry` are `null`

#### Scenario: Device triggers warn and are skipped

- **WHEN** an automation declares a `device_state`, `device_joined`, or `device_left`
  trigger while the registry is disabled
- **THEN** the trigger is not registered and a warning explains that the registry is
  disabled

### Requirement: Device Capability Schema Access

The registry MUST retain each tracked device's published capability schema — the
Zigbee2MQTT `exposes` description — and MUST make it readable by consumers.

The schema MUST be typed rather than opaque, describing at minimum, for each
declared entry: its kind, the property it reads or writes, whether it is
readable, writable, or both, its value type, and its constraints — numeric range
and step where applicable, permitted values where enumerated, and unit where
supplied. Composite entries that group nested features MUST preserve that
nesting.

The schema MUST be expressed in the shared, source-neutral capability vocabulary
rather than in a Zigbee-specific one, since sources that publish no schema of
their own describe themselves in the same terms. The registry maps what the
bridge publishes into that vocabulary; it does not define it.

An entry whose shape the engine does not recognise MUST be preserved and
surfaced rather than discarded, so that a consumer can still present it.

The schema MUST be included in the registry's persisted snapshot and restored on
load, so that capability information is available before the bridge republishes
its device list.

#### Scenario: Capability schema is readable

- **WHEN** a consumer reads a tracked device
- **THEN** the device's published capability schema is available, describing its
  readable and writable properties with their constraints

#### Scenario: Nested features are preserved

- **WHEN** a device publishes a composite entry grouping several features, such
  as a light with brightness and colour temperature
- **THEN** the nested features are preserved with their individual constraints

#### Scenario: Unrecognised entry is preserved

- **WHEN** a device publishes a capability entry of a kind the engine has no
  specific handling for
- **THEN** the entry is retained and surfaced rather than dropped

#### Scenario: Schema survives a restart

- **WHEN** the registry is loaded from its persisted snapshot before the bridge
  has republished its device list
- **THEN** each restored device's capability schema is available

#### Scenario: Device without a schema is well-formed

- **WHEN** a tracked device publishes no capability schema
- **THEN** it is described as having an empty schema rather than an absent one

### Requirement: Registry Persistence Default

Registry persistence MUST be enabled by default, matching the state store, so
that the device list and each device's capability schema are available
immediately on boot rather than only after the bridge republishes.

An operator MAY still disable it explicitly. Because this reverses the previous
default, an existing deployment that has never set `DEVICE_REGISTRY_PERSIST` MUST
begin persisting its snapshot after upgrading.

#### Scenario: Registry persistence is on when unset

- **WHEN** `DEVICE_REGISTRY_PERSIST` is not set and the registry is enabled
- **THEN** the registry snapshot is persisted and restored across restarts

#### Scenario: Devices are available before the bridge republishes

- **WHEN** the engine restarts and the bridge has not yet published its device
  list
- **THEN** the previously tracked devices and their capability schemas are
  already readable

#### Scenario: Registry persistence can still be disabled

- **WHEN** `DEVICE_REGISTRY_PERSIST` is explicitly set to false
- **THEN** no snapshot is written and the registry repopulates from the bridge
