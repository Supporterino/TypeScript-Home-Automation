## MODIFIED Requirements

### Requirement: Single Shared Persistence Implementation

The system MUST implement load-with-backup-recovery, the serialized save chain, atomic
writes, and the coalescing timer used by `StateManager`, `DeviceStateStore`,
`HomekitAccessoryCatalog`, and `DeviceRegistry` in one internal `JsonFileStore`. Each
store MUST keep its own snapshot serialization and restore validation, and
`DeviceRegistry` MUST use the helper's explicit `save()` rather than its timer.

#### Scenario: Stores delegate persistence to the helper

- **WHEN** the four store modules are inspected
- **THEN** each constructs a `JsonFileStore` and performs its load and save through it

#### Scenario: Public persistence APIs are unchanged

- **WHEN** existing consumers call `StateManager.save()`/`flush()`/`load()`,
  `DeviceStateStore.load()`/`save()`/`flush()`, the catalog's `load()`, debounced
  `save(): void`, and `flush()`, or `DeviceRegistry.load()`/`save()`
- **THEN** the signatures, return types, options, and defaults are unchanged, and the
  existing state-manager, device-state-store, device-catalog-source, HomeKit, and
  device-registry suites pass without modifying their existing cases

#### Scenario: Operator log output is unchanged

- **WHEN** a store loads, saves, or fails to save
- **THEN** it emits the same message text, fields, and levels as before the refactor:
  `State persisted to disk` at info with `keys` and `file`;
  `Device state persisted to disk` at info with `devices` and `file`;
  `HomeKit accessory catalog persisted` at debug with `entries` and `file`;
  `Device registry persisted to disk` at info with `devices`, `states`, `groups`, and
  `file`; and the existing load, corrupt-file, backup, and failure messages from the
  shared primitives

#### Scenario: Per-record serialization failures stay store-local

- **WHEN** a store's snapshot contains one value, record, device, state, or group that
  `JSON.stringify` cannot serialize
- **THEN** that store skips and logs it while building the contents string, the
  remaining entries are written, and the helper receives only the finished contents

### Requirement: No Store-Local Persistence Lifecycle

The stores that delegate to `JsonFileStore` MUST NOT declare a flush timer, save chain,
save scheduler, or perform-save method.

#### Scenario: Stores declare no persistence lifecycle

- **WHEN** the four store modules are inspected
- **THEN** none declares `flushTimer`, `saveChain`, `scheduleFlush`, or `performSave`
