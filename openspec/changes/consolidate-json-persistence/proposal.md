## Why

`StateManager`, `DeviceStateStore`, and `HomekitAccessoryCatalog` each hand-roll the
same JSON persistence lifecycle: a load that falls back to `.bak`, a serialized save
chain, a coalescing timer, `flush()`, parent-directory creation, and an atomic write.
The copies have already drifted — different method names, different log callbacks,
subtly different post-write ordering — so every durability fix or new option must be
made three times and can miss one store. One internal helper removes roughly 300
duplicated lines while leaving each store's domain logic (snapshot serialization,
restore validation, and lifecycle rules) separate.

## What Changes

- Add an internal `JsonFileStore` to `packages/core/src/state/json-persistence.ts`
  that owns: a backed `load()` through `readJsonWithBackup`, a serialized save
  chain, the coalescing `unref()`'d timer, `flush()`, `mkdir` + `writeJsonAtomically`,
  and per-write error logging.
- Refactor `StateManager`, `DeviceStateStore`, and `HomekitAccessoryCatalog` to
  delegate persistence to the helper; each keeps only its own snapshot serialization
  and restore validation.
- Preserve every public persistence API, option, default, on-disk format, durability
  and recovery semantic, and log line: `StateManager.save()/flush()/load()`,
  `DeviceStateStore.load()/save()/flush()`, catalog `load()`, debounced `save(): void`,
  and `flush()`, including the `./state.json`, `./device-state.json`, and 1000 ms
  defaults.
- Add `packages/core/tests/json-file-store.test.ts` proving that N mutations inside one
  window produce one write, concurrent `save()` calls serialize, a corrupt primary
  recovers from `.bak`, and `persist: false` writes nothing.
- Leave `DeviceRegistry` on the existing primitives (out of scope), and add no
  `@ts-ha/shared` contract, dependency-direction edge, config/env option, or CLI/web-ui
  change.

## Capabilities

### New Capabilities

- `json-persistence`: a single internal JSON-file store contract for durable atomic
  writes, `.bak` recovery, coalesced write-behind saves, serialized saves, and opt-out
  persistence, shared by the three core stores.

### Modified Capabilities

- None. This is a behaviour-preserving refactor: the persistence requirements in
  `state-management`, `device-state-store`, and `homekit` remain as written, and their
  existing suites must pass unmodified.

## Impact

- Repo: `ts-ha`.
- Code: `packages/core/src/state/json-persistence.ts`,
  `packages/core/src/state/state-manager.ts`,
  `packages/core/src/device-sources/device-state-store.ts`,
  `packages/core/src/services/homekit-accessory-catalog.ts`.
- Tests: new `packages/core/tests/json-file-store.test.ts`; existing `state-manager`,
  `device-state-store`, `device-catalog-source`, and `homekit-*` suites unchanged.
- Release: patch Changeset for `@ts-ha/core`.
- APIs/contracts/data: no change. The on-disk `state.json`, `device-state.json`, and
  `accessory-catalog.json` formats and defaults are identical, and `DeviceRegistry`
  persistence is untouched.
