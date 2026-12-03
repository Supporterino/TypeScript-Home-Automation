## 1. Registry migration

- [ ] 1.1 Construct a `JsonFileStore` in `DeviceRegistry` with `persist` (`persistenceOptions.persist ?? true`), `filePath` (`persistenceOptions.filePath ?? "./device-registry.json"`), the injected logger, and label `"device registry"`; move the snapshot building into a private `serialize(): JsonFileSnapshot` that keeps the per-device, per-state, and per-group `JSON.stringify` skip-and-warn loops, the `Object.fromEntries` map construction, and the `{ devices, states, groups }` wrapper; record the surviving devices/states/groups counts for the success log; keep `restore(parsed, file)` as the store's restore callback; make `load()` and `save()` await `this.persistence.load()`/`save()`; wire `onPersisted` to log `Device registry persisted to disk` at info with `devices`, `states`, `groups`, and `file`, and `onPersistFailed` to log `Failed to persist device registry` at error with `err` and `file`; delete the private `persist` field and the `mkdir`, `dirname`, `readJsonWithBackup`, and `writeJsonAtomically` imports and calls; do not call `scheduleSave()` or `flush()`, and do not pass a `flushTarget`. Verify with `bun test packages/core/tests/device-registry.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/zigbee/device-registry.ts

## 2. Tests, release, and verification

- [ ] 2.1 Extend the existing `describe("persistence")` in `packages/core/tests/device-registry.test.ts` without changing existing cases: add a delegation/no-legacy case that spies on `JsonFileStore.prototype.load`/`save` (one call each) and reads the registry source to assert it contains `new JsonFileStore(` and no `readJsonWithBackup(`, `writeJsonAtomically(`, `mkdir(`, or `dirname(` call; add a concurrent-save case using `Promise.all([registry.save(), registry.save()])` that spies on `JsonFileStore.prototype.save` for two delegations and instruments the helper's single-write method (`performSave`) with an in-flight counter, asserting a maximum of one write in flight, both promises resolve, the primary and `.bak` parse as complete snapshots, and no `.tmp` remains. Verify with `bun test packages/core/tests/device-registry.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/tests/device-registry.test.ts

- [ ] 2.2 Add a patch Changeset for `@ts-ha/core` describing the registry's move onto the shared `JsonFileStore` and confirming no public API, option, default, on-disk format, or behaviour change.
  - repo: ts-ha
  - deps: 1.1
  - touches: .changeset/*.md

- [ ] 2.3 Run `bun test packages/core/tests/device-registry.test.ts packages/core/tests/json-file-store.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test`; confirm `packages/core/src/zigbee/device-registry.ts` imports neither `node:fs/promises` nor `node:path` and calls none of the legacy primitives; fix findings only in the touched files.
  - repo: ts-ha
  - deps: 2.1, 2.2
  - touches: packages/core/src/zigbee/device-registry.ts, packages/core/tests/device-registry.test.ts
