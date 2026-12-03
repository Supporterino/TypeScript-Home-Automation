## Why

`DeviceRegistry` is the last module in `@ts-ha/core` that still orchestrates JSON
persistence by hand: `load()` calls `readJsonWithBackup`, and `save()` builds the
snapshot string and calls `mkdir` + `writeJsonAtomically` directly. `StateManager`,
`DeviceStateStore`, and `HomekitAccessoryCatalog` already delegate the same lifecycle to
the shared `JsonFileStore`, so the registry is the one remaining path that can drift from
the durability, recovery, and serialization rules the helper enforces. Moving it onto the
helper leaves one persistence implementation in `core`.

## What Changes

- Construct a `JsonFileStore` in `DeviceRegistry` with its `persist` option, `filePath`,
  logger, and the `"device registry"` label, and delegate `load()` and `save()` to it.
- Keep ownership of the `{ devices, states, groups }` snapshot shape and the per-device,
  per-state, and per-group `JSON.stringify` skip guards in a registry-owned `serialize()`
  callback, including the `__proto__`-safe map construction and the success counts.
- Keep `restore()` as the store's restore callback: skip malformed entries, never
  restore `Coordinator`, and let live MQTT data overwrite restored data.
- Drop the `mkdir`, `dirname`, `readJsonWithBackup`, and `writeJsonAtomically` imports
  and calls; keep `save()` explicit and un-debounced so the engine still awaits it on
  shutdown.
- Preserve defaults (`persist: true`, `./device-registry.json`, `"device registry"`) and
  the existing log messages for skipped entries, restore, save success, and save failure.
- Extend `packages/core/tests/device-registry.test.ts` with delegation, no-legacy-call,
  and concurrent-save cases proving writes stay serialized and `.bak` recovery still
  works.
- Add a patch Changeset for `@ts-ha/core`. No shared contract, dependency-direction,
  config/env, on-disk format, automation, or documentation change.

## Capabilities

### New Capabilities

<!-- none — this is a behaviour-preserving migration onto an existing internal helper -->

### Modified Capabilities

- `device-registry`: persistence delegates load and save to the shared `JsonFileStore`
  while keeping the snapshot shape, per-entry guards, defaults, log lines, restore
  semantics, and explicit un-debounced save; concurrent saves are serialized.
- `json-persistence`: the single shared persistence implementation now also backs
  `DeviceRegistry`, which keeps its own snapshot serialization and restore validation.

## Impact

- Repo: `ts-ha`.
- Code: `packages/core/src/zigbee/device-registry.ts`.
- Tests: `packages/core/tests/device-registry.test.ts`.
- Release: patch Changeset for `@ts-ha/core`.
- Specs: `openspec/specs/device-registry/spec.md`,
  `openspec/specs/json-persistence/spec.md` (via this change's deltas).
- APIs/contracts/data: no public API, option, default, on-disk format, config, shared
  contract, or dependency-direction change. `JsonFileStore` stays internal.
