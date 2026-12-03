## Context

`packages/core/src/state/json-persistence.ts` already exports the two durable
primitives — `readJsonWithBackup(filePath, logger, label, apply)` (primary → `.bak`,
`ENOENT` debug, restore-throw triggers backup) and `writeJsonAtomically(filePath,
contents, logger, label)` (temp file, `fsync`, best-effort `.bak`, rename). Three
stores reimplement the lifecycle around them:

- `StateManager` (`packages/core/src/state/state-manager.ts:51-351`): `persist` /
  `filePath` / `flushIntervalMs`, `flushTimer`, `saveChain`, `performSave()`,
  `scheduleFlush()`, `flush()`, `load()`.
- `DeviceStateStore`
  (`packages/core/src/device-sources/device-state-store.ts:47-228`): the same shape
  with a different label and restore guard.
- `HomekitAccessoryCatalog`
  (`packages/core/src/services/homekit-accessory-catalog.ts:119-419`): a debounced,
  synchronous-`save()` variant with `performWrite()` and a post-write
  `persistedLastSeenAt` update.

`DeviceRegistry` (`packages/core/src/zigbee/device-registry.ts`) also calls the
primitives but is explicitly out of scope and must keep working unchanged.

Two constraints shape the design:

1. Existing tests monkey-patch each state store's public `save()` and count calls to
   prove coalescing (`packages/core/tests/state-manager.test.ts:318-338`,
   `:353-374`, `:376-389`;
   `packages/core/tests/device-state-store.test.ts:178-248`). A scheduled flush must
   therefore call the store's public `save()`, not an internal helper method.
2. The three stores emit different success/failure logs (different levels, field
   names, and counts). A generic label-based log template would change operator
   output.

## Goals / Non-Goals

**Goals**

- One implementation of load-with-recovery, serialized saves, coalescing timer,
  `flush()`, `mkdir`, atomic write, and write-failure logging.
- Byte-identical on-disk formats, public APIs, options, defaults, and log lines.
- Existing store suites pass without modification.
- A helper-level test suite for the four required proofs.

**Non-Goals**

- Migrating `DeviceRegistry` to the helper.
- Changing config/env, the persisted shapes, or any `@ts-ha/shared` contract.
- New features, CLI/web-ui changes, or documentation rewrites.

## Decisions

### D1 — `JsonFileStore` class in the existing module

Add a class exported from the module for `core`-internal use beside the primitives
in `packages/core/src/state/json-persistence.ts`. It holds the timer, chain, and
options; the primitives stay exported unchanged for `DeviceRegistry`.

```ts
export interface JsonFileSnapshot {
  contents: string; // exact JSON written to disk
  count: number;    // count reported to the success callback
}

export interface JsonFileStoreOptions {
  logger: Logger;
  filePath: string;
  label: string;                 // passed to the primitives, e.g. "state"
  persist?: boolean;             // default true
  flushIntervalMs?: number;      // default 1000
  serialize: () => JsonFileSnapshot;
  restore: (parsed: Record<string, unknown>, file: string) => void;
  onPersisted: (count: number) => void;
  onPersistFailed: (err: unknown) => void;
  flushTarget?: () => Promise<void>; // default: () => this.save()
}

export class JsonFileStore {
  async load(): Promise<void>;
  async save(): Promise<void>;
  scheduleSave(): void;
  async flush(): Promise<void>;
}
```

- `load()`: early-return when `!persist`; otherwise
  `readJsonWithBackup(filePath, logger, label, restore)`.
- `save()`: early-return when `!persist`; chain `performSave()` onto `saveChain`.
- `performSave()`: `serialize()` → `mkdir(dirname(filePath), { recursive: true })` →
  `writeJsonAtomically(...)` → `onPersisted(count)`; catch → `onPersistFailed(err)`.
- `scheduleSave()`: early-return when `!persist`; `flushIntervalMs <= 0` runs the
  flush target immediately; otherwise create one `setTimeout`, `unref()` it, and run
  the target once.
- `flush()`: early-return when `!persist`; clear and null the timer; await the flush
  target.

Rejected: free functions plus a module-level state map (hidden global state); a
second module (the primitives and lifecycle belong together).

### D2 — Stores keep serialization and validation; the helper writes a finished string

`serialize()` returns the exact contents plus a count the state stores report on
success, so the per-record skip-on-unserializable logic and the catalog's
`{ version, entries }` wrapper stay in the stores. The helper never re-implements
`JSON.stringify` policy.

Rejected: a generic `JsonFileStore<T>` that serializes a value itself. It would force
the per-record guards into the helper (or lose them), and the catalog needs a wrapper
object and a different success count.

### D3 — `flushTarget` keeps the overridable `save()` in the timer path

`StateManager` and `DeviceStateStore` pass `flushTarget: () => this.save()`. The arrow
reads `this.save` at call time, so a test or caller that replaces the public method is
honoured. The catalog has a synchronous `save(): void` that only schedules a write, so
it omits `flushTarget`; its timer and `flush()` run the helper's serialized save
directly, because calling the catalog's own `save()` from the timer would schedule
another timer and keep re-arming.

Rejected: the timer calling `this.save()` on the helper directly. It would break the
existing coalescing tests. Rejected: moving the timer back into each store. It would
defeat the consolidation and violate the acceptance criteria.

### D4 — Logging stays in store callbacks

`onPersisted(count)` and `onPersistFailed(err)` are required options and contain the
exact existing calls:

- `StateManager`: `logger.info({ keys: count, file }, "State persisted to disk")` /
  `logger.error({ err, file }, "Failed to persist state")`.
- `DeviceStateStore`: `logger.info({ devices: count, file }, "Device state persisted to
  disk")` / `logger.error({ err, file }, "Failed to persist device state")`.
- `HomekitAccessoryCatalog`: update `persistedLastSeenAt` from the current entries,
  then `logger.debug({ entries: this.byQualifiedId.size, file }, "HomeKit accessory
  catalog persisted")` / `logger.error({ err, file }, "Failed to persist the accessory
  catalog")`.

Load-time messages already come from `readJsonWithBackup` and stay identical because
each store passes its current label (`"state"`, `"device state"`, `"HomeKit accessory
catalog"`).

Rejected: a single templated message per level. It would change field names and the
catalog's debug level.

### D5 — `persist` gating lives in the helper

The helper owns the `persist` check for `load()`, `save()`, `scheduleSave()`, and
`flush()`, so a disabled store cannot write through any path. `StateManager` and
`DeviceStateStore` pass their `persist` option; the catalog omits it and gets the
enabled default.

### D6 — Public surface of the stores is delegation only

- `StateManager`: constructor builds the helper; `load()`, `save()`, `flush()`, and
  every mutation call the helper; private `restore()` and a new private serializer
  remain. `flushTimer`, `saveChain`, `performSave()`, and `scheduleFlush()` are
  deleted.
- `DeviceStateStore`: same, with its existing `restore()` and serializer.
- `HomekitAccessoryCatalog`: constructor builds the helper with
  `flushIntervalMs: Math.max(debounceMs, 1)` — a 1 ms floor, because the helper treats
  `flushIntervalMs: 0` as write-per-mutation while the catalog's documented
  `debounceMs: 0` must still coalesce a synchronous burst into one write;
  `load()` delegates; `save(): void` calls `scheduleSave()`;
  `flush()` delegates; `restore()`, the serializer wrapper, `saveObservation()` and
  its `LAST_SEEN_PERSIST_INTERVAL_MS` throttle, and the mutation methods remain.
  `performWrite()` and the manual chain are deleted.

No barrel export and no `@ts-ha/shared` change. `DeviceRegistry` keeps calling the
primitives.

### D7 — Tests

New `packages/core/tests/json-file-store.test.ts`, following the existing flat
`bun:test` conventions (silent pino logger, a temp file or `mkdtemp`, cleanup of the
primary/`.bak`/`.tmp`, a local `sleep`):

1. **Coalescing** — schedule N saves with a short interval, count `onPersisted`, expect
   one write.
2. **Serialized concurrent saves** — issue several `save()` calls, track an in-flight
   counter incremented in `serialize` and decremented in `onPersisted`; expect a
   maximum of one in flight, all promises resolved, a valid final file, and no `.tmp`.
3. **`.bak` recovery** — write a valid `.bak` and a corrupt primary, call `load()`, and
   assert `restore` received the backup's contents.
4. **`persist: false`** — call `load()`, `scheduleSave()`, `save()`, and `flush()`, wait,
   and assert neither `serialize` nor `restore` was called and no file exists.

The existing store suites stay untouched; they are the regression proof for the public
APIs, defaults, and log output.

### D8 — Release

Add a patch Changeset for `@ts-ha/core` describing the internal consolidation. No
version bump for any other package, no config or API change.

## Contract Changes

None. The helper is `@ts-ha/core`-internal; `scripts/contract-inventory.json`,
`@ts-ha/shared`, and the dependency graph are untouched.

## Risks / Trade-offs

- **Callback seam drift** → The exact log text now lives in three callbacks instead of
  three methods. Existing suites assert some log lines; keep the callbacks
  byte-identical to the removed code and review them together.
- **`onPersisted` runs inside the write `try`** → A throwing success callback would be
  logged as a failed write after a successful file write. Keep the callbacks
  non-throwing (log calls and the catalog's map update only).
- **`flushTarget` indirection** → Passing a bound `save` reference at construction
  would miss a later override. Pass `() => this.save()`; the design requires the
  arrow.
- **Catalog post-write window** → `serialize()` snapshots entries, then
  `onPersisted` updates `persistedLastSeenAt` from the current entries. A `record()`
  between the two can mark an unwritten `lastSeenAt` as persisted; this window already
  exists in the current `performWrite()` and is preserved.
- **`DeviceRegistry` still duplicates the pattern** → Explicitly out of scope; it
  keeps the primitives and its behaviour is unchanged. A follow-up can adopt the
  helper separately.
- **No parent-directory `fsync`** → Pre-existing in `writeJsonAtomically`; unchanged
  here.
- **`flush()` now short-circuits when `persist` is false** → No timer can exist in that
  state and the old `save()` was a no-op, so there is no observable change.

## Migration Plan

- No config, file-format, or API migration: the three files are read and written
  exactly as before, and the `.bak`/`.tmp` names are unchanged.
- Rollback: revert the code; the previous implementations read the same files.

## Open Questions

None. The request fixes the scope, APIs, defaults, semantics, and acceptance criteria.
