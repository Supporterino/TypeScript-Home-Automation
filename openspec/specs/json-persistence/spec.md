# json-persistence Specification

## Purpose

TBD - created by archiving change consolidate-json-persistence. Update Purpose after archive.

## Requirements

### Requirement: Single Shared Persistence Implementation

The system MUST implement load-with-backup-recovery, the serialized save chain, atomic
writes, and a coalescing timer in one internal `JsonFileStore`. The coalescing timer
serves the three debounced stores, `StateManager`, `DeviceStateStore`, and
`HomekitAccessoryCatalog`. `DeviceRegistry` uses only the helper's explicit `save()` and
never the timer, so its save stays un-debounced. Each store MUST keep its own snapshot
serialization and restore validation.

#### Scenario: Stores delegate persistence to the helper

- **WHEN** the four store modules are inspected
- **THEN** each constructs a `JsonFileStore` and performs its load and save through it

#### Scenario: Public persistence APIs are unchanged

- **WHEN** existing consumers call `StateManager.save()`/`flush()`/`load()`,
  `DeviceStateStore.load()`/`save()`/`flush()`, the catalog's `load()`, debounced
  `save(): void`, and `flush()`, or `DeviceRegistry.load()`/`save()`
- **THEN** the signatures, return types, options, and defaults are unchanged, and the
  existing state-manager, device-state-store, device-catalog-source, HomeKit, and
  device-registry cases are neither removed nor weakened; a case may be renamed or
  strengthened only when its new assertions still cover everything it asserted before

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

### Requirement: Internal-Only Helper

`JsonFileStore` MUST stay internal to `@ts-ha/core`: it MUST NOT be exported from the
package barrel and MUST NOT become a `@ts-ha/shared` contract.

#### Scenario: The helper is not part of the public surface

- **WHEN** the `@ts-ha/core` barrel and the shared contract inventory are inspected
- **THEN** `JsonFileStore` is absent from both

### Requirement: Atomic Durable Writes

The helper MUST create the parent directory, write the serialized contents to
`<filePath>.tmp`, flush the file handle to disk, preserve any existing primary as
`<filePath>.bak` on a best-effort basis, and rename the temp file over the primary. A
write failure MUST be logged through the store's failure callback and MUST NOT reject
the caller's promise or prevent a later save.

#### Scenario: Successful write rotates the backup and leaves no temp file

- **WHEN** a save completes successfully and a prior primary file existed
- **THEN** the primary parses as the new contents, `<filePath>.bak` holds the prior
  contents, and no `<filePath>.tmp` remains

#### Scenario: A failed write is logged and does not wedge persistence

- **WHEN** a save fails because the parent path cannot be created
- **THEN** the failure is logged at error level, the save promise resolves, and a
  later save after the obstruction is removed succeeds and writes the file

### Requirement: Load With Backup Recovery

The helper MUST read and apply the primary file. On `ENOENT` it MUST log at debug and
start empty. When parsing or the store's restore validation throws, it MUST log an
error and apply `<filePath>.bak`; if the backup is missing or also fails, it MUST log
an error and leave the store empty. `load()` MUST NOT throw because of a missing,
corrupt, or malformed file.

#### Scenario: Corrupt primary recovers from the backup

- **WHEN** the primary file is not valid JSON and a valid `<filePath>.bak` exists
- **THEN** the restore callback receives the backup's parsed contents, the corruption
  is logged, and `load()` resolves

#### Scenario: Missing primary starts empty

- **WHEN** no primary file exists
- **THEN** the helper logs at debug and `load()` resolves without applying anything

#### Scenario: Corrupt primary and corrupt backup start empty

- **WHEN** both the primary and the backup are unparseable
- **THEN** both failures are logged and `load()` resolves without throwing

#### Scenario: Restore validation failure triggers backup recovery

- **WHEN** the primary parses but the store's restore callback throws because the
  shape is invalid
- **THEN** the helper treats the primary as corrupt and applies the backup

### Requirement: Coalesced Write-Behind Saves

The helper MUST coalesce mutations scheduled within one `flushIntervalMs` window into
a single write, MUST keep at most one timer pending, and MUST `unref()` that timer. A
`flushIntervalMs` of `0` MUST save on every mutation.

#### Scenario: A burst of mutations produces one write

- **WHEN** many mutations schedule saves inside one flush interval
- **THEN** exactly one write is performed after the interval, containing all of them

#### Scenario: Zero interval writes on every mutation

- **WHEN** `flushIntervalMs` is `0` and several mutations occur
- **THEN** each mutation produces its own write

### Requirement: Flush Completes Pending Writes

`flush()` MUST cancel a pending timer and perform one write immediately.

#### Scenario: Flush writes immediately and cancels the timer

- **WHEN** a mutation schedules a save with a long interval and `flush()` is called
  before it elapses
- **THEN** the pending timer is cancelled, the current contents are written
  immediately, and no later duplicate write occurs

### Requirement: Scheduled Saves Use the Store Save Path

For the stores whose public `save()` performs a write — `StateManager` and
`DeviceStateStore` — a scheduled write MUST invoke that public save path (or a
configured flush target), not an internal helper method, so an overridden `save()`
still runs. The catalog's public `save(): void` only schedules a write, so its timer
MUST instead run the helper's serialized save directly, even when `save()` has been
replaced.

#### Scenario: A store save override is invoked by the timer

- **WHEN** `StateManager` or `DeviceStateStore` replaces its public `save()` and a
  scheduled interval elapses
- **THEN** the replacement is invoked once and delegates to the helper's serialized
  save

#### Scenario: The catalog timer does not re-arm through its own save

- **WHEN** the HomeKit catalog's scheduled interval elapses, including when its public
  `save()` has been replaced
- **THEN** the helper performs the serialized write directly and that run does not
  schedule another write

### Requirement: Serialized Saves

The helper MUST chain `save()` calls so that no two writes run concurrently, and every
caller's promise MUST resolve after its own write completes.

#### Scenario: Concurrent saves do not overlap

- **WHEN** several `save()` calls are issued without awaiting the earlier ones
- **THEN** at most one write is in flight at a time, every promise resolves, the final
  primary file is valid JSON, and no `<filePath>.tmp` remains

### Requirement: Persistence Opt-Out

When `persist` is `false`, the helper MUST not load, schedule, or write, MUST not
invoke the store's serializer, and MUST not create the file, temp file, or backup.
Stores that expose a `persist` option MUST map it to the helper unchanged. The
HomeKit catalog, which has no `persist` option, MUST use the helper's enabled default.

#### Scenario: Disabled persistence writes nothing

- **WHEN** `persist` is `false` and `load()`, mutations, `save()`, and `flush()` are
  called
- **THEN** the serializer and restore callback are never invoked and no primary,
  temp, or backup file is created

#### Scenario: The catalog always persists

- **WHEN** the HomeKit catalog records an entry
- **THEN** it schedules a debounced write through the helper, because the catalog has
  no persistence opt-out
