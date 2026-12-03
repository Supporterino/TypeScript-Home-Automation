## MODIFIED Requirements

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
