## Context

`createEngine()` (`packages/core/src/engine.ts:281-314`) owns the only implementation
of the state-to-stream mapping: one `stateManager.onAnyChange` handler checks the
reserved namespaces and emits `automation`, `room`, `room_membership`, `wall`, or
`state`. It sits between the `EventBus` construction (`engine.ts:264`) and the
readiness wiring (`engine.ts:316-327`), and it is installed eagerly when the engine is
created.

The mapping's inputs already exist as single-source contracts:

- `AUTOMATION_ENABLED_PREFIX` in `packages/core/src/automation-manager.ts:36`
  (`$internal:automation-enabled:`)
- `ROOM_PREFIX` and `ROOM_ASSIGNMENT_PREFIX` in `packages/core/src/room-manager.ts:14,20`
  (`$internal:room:`, `$internal:room-assignment:`)
- `WALL_PREFIX` in `packages/core/src/wall-manager.ts:20` (`$internal:wall:`)
- `isReservedStateKey` and `INTERNAL_STATE_PREFIX` in
  `packages/core/src/state/state-manager.ts:12-17`

The emitted shapes are the shared `StreamEvent` union
(`packages/shared/src/events.ts:107-121`), and the wall kinds are
`WallChangeKind = "created" | "updated" | "deleted"` (`packages/shared/src/wall.ts`).
`StateManager` notifies on a changed `set` with `(newValue, oldValue)` and on a
`delete` with `(undefined, oldValue)` (`state-manager.ts:127-138,168-178`), which is
exactly what the wall kind derivation relies on.

The endpoint suites `packages/core/tests/engine.test.ts` (state and automation at
`:965-993`, room and membership at `:1664-1731`, wall at `:1776-1819`) assert the
payloads end to end today. Those existing assertions are the regression proof and stay
unchanged. One sibling case is added for an unmapped reserved key written through
`setInternal` (`:995-1005`): it is deliberately redundant with the unit suite and with
the wall assertion at `:1788-1819`, and exists because the repo's `test:affected` gate
treats a changeset-only diff as a failing test filter.

## Goals / Non-Goals

**Goals**

- One internal helper owning the mapping, testable without an engine.
- Byte-identical events: same categories, fields, values, and wall kinds.
- A removable subscription, following the existing wiring-helper convention.
- A focused unit suite driving a real `StateManager` and `EventBus`.

**Non-Goals**

- Changing `EventBus`, the `StreamEvent` schema, the readiness emitter, or any
  log-category mapping.
- Changing when or how often the subscription is installed.
- Extracting the other wiring in `createEngine()`.
- Any public API, shared contract, docs, or user-facing behaviour change.

## Decisions

### D1 — One helper in `events/`, mirroring the existing wiring shape

`packages/core/src/events/state-events.ts` exports:

```ts
export function wireStateEvents(state: StateManager, events: EventBus): () => void
```

It registers one handler with `state.onAnyChange`, maps each notification, and returns
`() => state.offAnyChange(handler)`. This mirrors
`wireDeviceEvents` (`packages/core/src/device-sources/device-event-bridge.ts:47-162`)
and `wireStateWriteAttribution` (`packages/core/src/observability/state-write-attribution.ts`),
which also return a `() => void` that removes their own listener. The helper is not
added to `packages/core/src/index.ts`, because the request keeps it internal and the
TypeScript bar says to minimise the exported surface.

Rejected: a class (the repo models these wiring units as functions); exporting it from
the barrel (it would become public surface for no consumer); placing it under `state/`
(the mapping is an event-stream concern, and `events/` already holds the hub); leaving
it inline behind a local function in `engine.ts` (still untestable without an engine).

### D2 — The mapping moves verbatim, including order and casts

The handler keeps the current if/return chain in the same order: automation enabled,
room, room assignment, wall, generic reserved check, then the state fallback. The
payloads are unchanged:

- `Boolean(newValue)` for `automation.enabled`;
- `(newValue as Room | undefined) ?? null` for `room.room`;
- `(newValue as string | undefined) ?? null` for `room_membership.roomId`;
- the exact wall kind chain
  `oldValue === undefined ? "created" : newValue === undefined ? "deleted" : "updated"`;
- `{ key, value: newValue, previous: oldValue }` for the state category — the field is
  `previous`.

The check order is preserved even where two namespaces cannot shadow each other, so a
future prefix change cannot silently reorder the mapping. `Room` stays a type-only
import from `room-manager`; no prefix or predicate is copied.

Rejected: rewriting the mapping as a lookup table or a `switch`. The request asks for a
verbatim move, and a table would restate the prefix constants rather than import them.

### D3 — The engine calls the helper once and trims the imports

`engine.ts` replaces `engine.ts:283-314` with:

```ts
wireStateEvents(stateManager, eventBus);
```

at the same location, before the readiness wiring, so installation timing and the
engine-lifetime subscription are unchanged. The engine deliberately ignores the
returned unsubscribe, matching the plan to keep the subscription for the process's
life; the helper still returns one, and the test proves it works.

The imports that become unused are removed, because Biome's unused-import rule fails
`check:ci`:

- `AUTOMATION_ENABLED_PREFIX` from `automation-manager` (keep `AutomationManager`)
- `ROOM_ASSIGNMENT_PREFIX`, `ROOM_PREFIX`, and `type Room` from `room-manager` (keep
  `RoomManager`)
- `isReservedStateKey` from `state/state-manager` (keep `StateManager` and
  `StateManagerOptions`)
- `WALL_PREFIX` from `wall-manager` (keep `WallManager`)

The helper is imported from `./events/state-events.js`.

### D4 — Unit suite with a real store and a real bus

`packages/core/tests/state-events.test.ts` follows core test conventions
(`bun:test`, a module-level `pino({ level: "silent" })`, relative `../src/*.js`
imports, at most two `describe` levels, a verb-first test name). It constructs
`new StateManager(logger, { persist: false })` and `new EventBus()`, subscribes a
collector array with `events.subscribe((event) => received.push(event))`, and
asserts full object equality so a renamed field fails.

Reserved writes must go through `setInternal` / `deleteInternal`: the public `set` and
`delete` reject a reserved key, so using them would throw instead of exercising the
mapping. The wall cases write the same key twice with a different profile for
`updated` (StateManager only notifies when the value changes), and `deleteInternal`
for `deleted` / `null` cases.

The unsubscribe case captures the helper's return value, calls it, mutates an ordinary
key, and asserts no new event. A second scenario registers another `onAnyChange`
listener before unsubscribing and asserts that listener still fires.

### D5 — No contract, docs, or catalogue change

No `@ts-ha/shared` symbol is added or changed; the helper consumes existing types. No
`scripts/contract-inventory.json` entry, no `packages/core/src/index.ts` export, no
dependency-direction edge, and no new dependency. The mapping is not described in
`docs/`, and no user-facing behaviour changes, so no docs or nav update is needed.

### D6 — Patch Changeset

A patch Changeset for `@ts-ha/core` records the internal extraction, following the
precedent of the internal `CachedJsonClient` extraction. It is released even though
nothing user-visible changes, because the package's shipped source changes; the
Changeset states that explicitly. This adds no dependency, so no manifest or lockfile
change is involved.

## Contract Changes

None. The helper stays inside `@ts-ha/core`; the only dependency edge remains the
existing `core` → `shared`.

## Risks / Trade-offs

- **Payload drift** → The test asserts whole objects, so renaming `previous` to
  `oldValue`, dropping `Boolean`, or changing a `null` fallback fails. The end-to-end
  `engine.test.ts` assertions cover the same payloads through a real engine, and the
  added suppression case is intentionally redundant coverage.
- **Engine test file changed** → The diff adds one case to
  `packages/core/tests/engine.test.ts` (`:995-1005`), a file that task 3.1's declared
  `touches` does not name; it is test-only and leaves every existing assertion
  untouched. This reword keeps `tasks.md` exactly as approved, so the metadata gap is
  reported here instead of fixed. If reviewers prefer no unexpected test-file change,
  the added case is redundant with `:1788-1819` and can be dropped without touching
  production code or the unit suite.
- **Reserved writes in tests** → Tests must use `setInternal`/`deleteInternal`; the
  public API throws on `$internal:*`. Using it would produce a throw, not a missing
  event, so the failure is obvious.
- **Wall `updated` depends on change detection** → `StateManager` notifies only when
  the value differs, so the second write must carry a different profile. A repeated
  identical write would emit nothing by design, not because of the helper.
- **Unused imports break the gate** → Biome fails on unused imports, so the engine
  import trim is mandatory. A build that leaves one behind fails `check:ci`.
- **No cycle** → `events/state-events.ts` imports the managers and `StateManager`;
  those modules import `state-manager` only, and no core module imports `../events/`
  except the engine and the existing event consumers. No new cycle is introduced.
- **Visibility ordering** → `device_visibility` is emitted by `DeviceVisibility`
  (`device-visibility.ts:66`) through its own change hook, not by this mapping. The
  `$internal:hidden:` write is caught by the generic suppression branch, so the
  registration order of the two listeners is irrelevant.
- **Changeset assumption** → A patch Changeset is included per repo release
  convention even though the extraction is internal and behaviour-preserving; a
  reviewer who does not want a release entry can drop task 3.1 without affecting the
  code or tests.

## Migration Plan

No data, API, or configuration migration. State persistence keys and event payloads
are unchanged; a restart behaves exactly as before. Rollback is a code revert.

## Open Questions

None. The request fixes the module path, exported name, signature, mapping, test
coverage, and acceptance criteria.
