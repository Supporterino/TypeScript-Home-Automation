## Context

`DeviceRegistry` (`packages/core/src/zigbee/device-registry.ts`) is the last `core`
module that composes the JSON persistence primitives itself: `load()` calls
`readJsonWithBackup`, and `save()` builds the snapshot string and then calls
`mkdir(dirname(filePath), { recursive: true })` and `writeJsonAtomically`. `StateManager`,
`DeviceStateStore`, and `HomekitAccessoryCatalog` already construct the internal
`JsonFileStore` from `packages/core/src/state/json-persistence.ts`; that class owns the
`persist` gate, load-with-`.bak` recovery, the serialized save chain, directory creation,
atomic writes, and the failure callback.

The registry's public shape must not move: the constructor, `load()`, `save()`, the
`DeviceRegistryPersistenceOptions` fields, the `{ devices, states, groups }` snapshot, the
`"device registry"` label, the defaults (`persist: true`, `./device-registry.json`), and
every log line stay as they are. The engine calls `load()` before `start()` and awaits
`save()` during shutdown (`engine.ts`), so `save()` stays explicit and un-debounced. The
registry has no mutation-driven write path, so it never calls `scheduleSave()` or
`flush()`.

## Goals / Non-Goals

**Goals**

- Make `DeviceRegistry` load and save through the shared `JsonFileStore`, so `core` has
  one persistence lifecycle.
- Keep the snapshot shape, per-entry serialization guards, restore semantics, defaults,
  public API, and log lines byte-identical.
- Prove at the registry level that two concurrent `save()` calls are serialized and that
  corrupt-primary `.bak` recovery still works.

**Non-Goals**

- Adding debounced or mutation-driven registry saves.
- Changing the snapshot format, adding a version field, or changing any env/config
  option or default.
- Changing `JsonFileStore` itself, its public surface, or its other consumers.
- Touching automations, docs, `@ts-ha/shared`, the CLI, or the web UI.

## Decisions

### D1 — Construct one `JsonFileStore` in the registry constructor

The constructor keeps resolving the existing options and builds the helper:

```ts
this.filePath = persistenceOptions.filePath ?? "./device-registry.json";
this.persistence = new JsonFileStore({
  logger,
  filePath: this.filePath,
  label: "device registry",
  persist: persistenceOptions.persist ?? true,
  serialize: () => this.serialize(),
  restore: (parsed, file) => this.restore(parsed, file),
  onPersisted: () => { /* success log from the last serialized counts */ },
  onPersistFailed: (err) => {
    this.logger.error({ err, file: this.filePath }, "Failed to persist device registry");
  },
});
```

The private `persist` field is deleted because the helper now owns the gate; the
`DeviceRegistryPersistenceOptions` interface is unchanged. No `flushTarget` is passed:
the helper's default target is its own `save()`, and nothing schedules or flushes it.

Rejected: accepting a pre-built `JsonFileStore` through a new constructor option. It
would change the public options shape and make every call site responsible for the label
and callbacks. Rejected: keeping the primitives and only wrapping them in a local helper;
it defeats the single-persistence-path goal.

### D2 — The registry keeps the snapshot and guards in `serialize()`

`save()`'s current body moves into a private `serialize(): JsonFileSnapshot`. It keeps:

- the per-device, per-state, and per-group `JSON.stringify` probes that skip and warn
  about unserializable entries;
- `Object.fromEntries` for the device and state maps, so a `__proto__` key stays an own
  data property;
- the exact `{ devices, states, groups }` wrapper and the `JSON.stringify(..., null, 2)`
  formatting.

`JsonFileSnapshot` carries one `count`, but the existing success log reports three
counts. The serializer therefore records the surviving device, state, and group counts
on the instance immediately before returning, and `onPersisted` logs those recorded
counts. Saves are chained, so no second `serialize()` can run between the record and its
`onPersisted`.

Rejected: widening `JsonFileSnapshot.count` into a store-specific object. It would push
the registry's log shape into the shared helper and ripple through the other three
stores. Rejected: recomputing counts from the live maps inside `onPersisted`; that
overcounts entries the serializer skipped.

### D3 — `load()` and `save()` stay delegation-only; `restore()` is unchanged

```ts
async load(): Promise<void> {
  await this.persistence.load();
}

async save(): Promise<void> {
  await this.persistence.save();
}
```

`restore(parsed, file)` keeps its current body: top-level shape validation (throwing so
the helper falls back to `.bak`), skip-and-warn for malformed devices/states/groups and
group members, the `Coordinator` exclusion, per-device subscriptions, and the
`Device registry restored from disk` log with `devices`, `states`, and `file`.

The helper's `load()` already skips when `persist` is false, so the registry's previous
`if (!this.persist) return;` guards disappear with the field, not the behaviour.
`save()` remains awaited on shutdown and is never scheduled.

### D4 — Logging stays in registry callbacks

- `serialize()` keeps the three skip warnings:
  `Skipping unserializable device while persisting the device registry`,
  `Skipping unserializable device state while persisting the device registry`, and
  `Skipping unserializable group while persisting the device registry`.
- `restore()` keeps its four skip warnings and the restore success line.
- `onPersisted` emits `Device registry persisted to disk` at info with `devices`,
  `states`, `groups`, and `file`, using the counts recorded by the last serialize.
- `onPersistFailed` emits `Failed to persist device registry` at error with `err` and
  `file`.

Load-time messages (`Persisted device registry file is corrupt, attempting backup
recovery`, `No persisted device registry file found, starting fresh`, the backup lines)
come from the helper with the same `"device registry"` label and are unchanged.

Rejected: a generic label-based success log. It would drop the registry's three counts.

### D5 — Tests pin delegation, the absence of the primitives, and serialization

Extend the existing `describe("persistence")` in
`packages/core/tests/device-registry.test.ts` without removing or weakening any existing
case; a case may be renamed or strengthened only when its new assertions still cover
everything it asserted before. The defaults case is renamed from `defaults persist to true
when no persistence options are given` to `Persistence defaults are unchanged when no
persistence options are given`, keeping its assertions and adding the default-path and
label checks:

1. **Delegation and no legacy path** — spy on `JsonFileStore.prototype.load` and `save`
   and assert one call each for `registry.load()`/`registry.save()`; read the module
   source with `new URL("../src/zigbee/device-registry.ts", import.meta.url)` and assert
   it contains `new JsonFileStore(` and no `readJsonWithBackup(`, `writeJsonAtomically(`,
   `mkdir(`, or `dirname(` call. This mirrors the sibling
   `device-state-store-persistence.test.ts` and
   `homekit-accessory-catalog-persistence.test.ts` conventions.
2. **Concurrent saves** — issue `Promise.all([registry.save(), registry.save()])` after
   emitting a device and its state. Spy on `JsonFileStore.prototype.save` to prove two
   delegations, and instrument the helper's single-write method (`performSave`, via a
   prototype cast) with an in-flight counter to assert a maximum of one concurrent
   write. Assert both promises resolve, the primary and `.bak` parse as complete
   snapshots, and no `<filePath>.tmp` remains. The existing corrupt-primary-recovers-
   from-`.bak` case stays as the recovery regression.

Rejected: testing only that both files are valid. Without the in-flight counter a test
cannot distinguish serialized writes from a lucky interleaving.

### D6 — Release

Add a patch Changeset for `@ts-ha/core` describing the internal migration and confirming
no public API, option, default, on-disk format, or behaviour change.

## Contract Changes

None. `JsonFileStore` remains internal to `@ts-ha/core`: it is not re-exported from the
package barrel and is not a `@ts-ha/shared` contract. The dependency graph, config env
schema, snapshot format, and every consumer of `DeviceRegistry` are untouched.

## Risks / Trade-offs

- **Success counts live in a serializer-side field** → `onPersisted` reads the counts
  recorded by the immediately preceding `serialize()`. The helper serializes and writes
  one save at a time, so the pairing holds; a failure path logs `onPersistFailed` and
  never reads the counts.
- **The concurrency test reaches into the helper's `performSave`** → The name is an
  internal helper detail. If `JsonFileStore` renames it, update the test; the assertion
  that both primary and backup parse and no `.tmp` remains still validates the observable
  contract on its own.
- **Callback seam drift** → The exact skip, restore, success, and failure messages now
  live in registry callbacks instead of inline in `save()`. Keep the text and fields
  byte-identical to the removed code; the existing suite asserts many of them.
- **`onPersisted` runs inside the helper's write `try`** → A throwing success callback
  would be reported as a failed write after a successful file write. The callback only
  logs.
- **No parent-directory `fsync`** → Pre-existing in `writeJsonAtomically`; unchanged by
  this migration.

## Migration Plan

- No config, file-format, or API migration. Existing `device-registry.json` and `.bak`
  files read and write exactly as before, with the same names and defaults.
- Deploying the change does not rewrite the file; the first shutdown save goes through
  the shared helper and rotates `.bak` as the previous code did.
- Rollback: revert the code; the previous implementation reads the same files.

## Open Questions

None. The intake fixes the scope, defaults, log lines, restore semantics, and acceptance
criteria, and the dependency (`consolidate-json-persistence`) has landed.
