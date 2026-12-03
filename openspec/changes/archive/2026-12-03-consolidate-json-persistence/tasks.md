## 1. Shared helper

- [x] 1.1 Add `JsonFileStore` to `packages/core/src/state/json-persistence.ts`: an options object with `logger`, `filePath`, `label`, `persist` (default `true`), `flushIntervalMs` (default `1000`), `serialize(): { contents, count }`, `restore(parsed, file)`, `onPersisted(count)`, `onPersistFailed(err)`, and `flushTarget` (default its own `save()`); implement `load()` through `readJsonWithBackup`, the `saveChain`-serialized `save()`, `performSave()` doing `mkdir(dirname(filePath), { recursive: true })` + `writeJsonAtomically` + callbacks, the single `unref()`'d coalescing timer in `scheduleSave()`, and `flush()` clearing the timer and awaiting the target. Keep `readJsonWithBackup` and `writeJsonAtomically` exported and unchanged for `DeviceRegistry`, and do not add the helper to `packages/core/src/index.ts`. Verify with `bun run typecheck`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/state/json-persistence.ts

- [x] 1.2 Refactor `StateManager` persistence onto `JsonFileStore`: construct it with label `state`, the `persist`/`filePath`/`flushIntervalMs` options, a serializer that keeps the per-key `JSON.stringify` skip and `Skipping unserializable state value while persisting` warning, the existing `restore()`, the `State persisted to disk`/`Failed to persist state` callbacks, and `flushTarget: () => this.save()`; delegate `load()`, `save()`, and `flush()`, and route `writeValue()`/`deleteValue()` to `scheduleSave()`. Delete `flushTimer`, `saveChain`, `performSave()`, and `scheduleFlush()`. Verify with `bun test packages/core/tests/state-manager.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/src/state/state-manager.ts

- [x] 1.3 Refactor `DeviceStateStore` persistence onto `JsonFileStore`: construct it with label `device state`, the `persist`/`filePath`/`flushIntervalMs` options, a serializer that keeps the per-record skip and `Skipping unserializable device state while persisting` warning, the existing `restore()` with `isDeviceStateRecord` and `Skipping malformed device state record while loading`, the `Device state persisted to disk`/`Failed to persist device state` callbacks, and `flushTarget: () => this.save()`; delegate `load()`, `save()`, and `flush()`, and route `record()`/`prune()` to `scheduleSave()`. Delete `flushTimer`, `saveChain`, `performSave()`, and `scheduleFlush()`. Verify with `bun test packages/core/tests/device-state-store.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/src/device-sources/device-state-store.ts

- [x] 1.4 Refactor `HomekitAccessoryCatalog` persistence onto `JsonFileStore`: construct it with label `HomeKit accessory catalog`, `flushIntervalMs: Math.max(debounceMs, 1)` (a 1 ms floor so `debounceMs: 0` still coalesces a synchronous burst into one write), a serializer for `{ version: 1, entries }`, the existing `restore()`, an `onPersisted` that refreshes `persistedLastSeenAt` from the current entries and logs `HomeKit accessory catalog persisted` at debug with the current entry count, and a `Failed to persist the accessory catalog` failure callback; keep `save(): void` delegating to `scheduleSave()` (no `persist` option), `flush()` delegating to the helper, and `saveObservation()` unchanged. Delete `flushTimer`, `saveChain`, `write()`, and `performWrite()`. Verify with `bun test packages/core/tests/homekit-accessory-catalog.test.ts packages/core/tests/device-catalog-source.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/src/services/homekit-accessory-catalog.ts

## 2. Tests, release, and verification

- [x] 2.1 Add `packages/core/tests/json-file-store.test.ts` using `bun:test`, a silent pino logger, a temp directory or `./test-json-file-store.json`, cleanup of the primary/`.bak`/`.tmp`, and a local `sleep`: prove N scheduled mutations in one window produce one `onPersisted`; concurrent `save()` calls never overlap (track an in-flight counter incremented in `serialize` and decremented in `onPersisted`) and leave a valid file with no `.tmp`; a corrupt primary with a valid `.bak` applies the backup through `restore`; and `persist: false` never calls `serialize` or `restore` and creates no file. Verify with `bun test packages/core/tests/json-file-store.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/tests/json-file-store.test.ts

- [x] 2.2 Add a patch Changeset for `@ts-ha/core` describing the internal JSON-persistence consolidation and confirming no public API, on-disk format, or behaviour change; list only `@ts-ha/core`.
  - repo: ts-ha
  - deps: 1.2, 1.3, 1.4
  - touches: .changeset/*.md

- [x] 2.3 Run the targeted suites (`state-manager`, `device-state-store`, `homekit-accessory-catalog`, `device-catalog-source`, `json-file-store`), then `bun run typecheck && bun run check:ci && bun run test`; confirm the three refactored modules declare no `flushTimer`, `saveChain`, `scheduleFlush`, or `performSave`; fix findings only inside the touched files.
  - repo: ts-ha
  - deps: 1.2, 1.3, 1.4, 2.1, 2.2
  - touches: packages/core/src/state/**, packages/core/src/device-sources/device-state-store.ts, packages/core/src/services/homekit-accessory-catalog.ts, packages/core/tests/json-file-store.test.ts
