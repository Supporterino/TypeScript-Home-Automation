## Why

`createEngine()` still contains the inline `stateManager.onAnyChange` handler that
maps reserved state namespaces to realtime event categories. Device events and
state-write attribution already live in `wireDeviceEvents()` and
`wireStateWriteAttribution()`, so this handler is the last untested event mapping
buried in the engine factory: `engine.ts` stays large, and the mapping can only be
exercised by starting a whole engine. Extracting it into one wiring helper makes the
category contract unit-testable while keeping the emitted events identical.

## What Changes

- Add an internal `packages/core/src/events/state-events.ts` exporting
  `wireStateEvents(state: StateManager, events: EventBus): () => void`, following the
  existing wiring-helper shape: subscribe, then return a function that removes the
  subscription.
- Move the mapping verbatim: `$internal:automation-enabled:` → `automation` with
  `Boolean(newValue)`; `$internal:room:` → `room` with `null` when deleted;
  `$internal:room-assignment:` → `room_membership` with `null` when unassigned;
  `$internal:wall:` → `wall` with `created` / `updated` / `deleted` derived from
  `oldValue` and `newValue`; any other `$internal:` key suppressed; every other key →
  `state` with `{ key, value, previous }`.
- Replace the inline handler in `createEngine()` with one
  `wireStateEvents(stateManager, eventBus)` call at the same registration point, and
  remove the imports the inline block used.
- Add `packages/core/tests/state-events.test.ts` driving a real `StateManager`
  (`persist: false`) and an `EventBus`: one event per category, the three wall kinds,
  suppression of an unmapped reserved key, the returned unsubscribe stopping delivery,
  and another global listener surviving that unsubscribe.
- Add one engine-level unmapped-reserved-key suppression case to
  `packages/core/tests/engine.test.ts`, leaving every existing assertion in that file
  unchanged.
- Add a patch Changeset for `@ts-ha/core`.

## Capabilities

### New Capabilities

- `state-event-wiring`: the internal mapping from every state mutation to exactly one
  typed realtime event — or none for an unmapped reserved key — and the removable
  subscription that installs it.

### Modified Capabilities

None. Every emitted category and payload field is unchanged; the client-visible
category contract stays with `realtime-events`.

## Impact

- Repo: `ts-ha`.
- Code: new `packages/core/src/events/state-events.ts`; `packages/core/src/engine.ts`
  replaces the inline block and trims the imports it made unused. The namespace
  prefixes are imported from their existing declaration sites, not re-declared.
- Tests: new `packages/core/tests/state-events.test.ts`, plus the engine-level
  suppression case above in `packages/core/tests/engine.test.ts`. Every existing
  assertion in that file, and in `event-stream.test.ts`, `http-server.test.ts`, and
  `event-bus.test.ts`, stays unchanged and keeps passing as the end-to-end regression
  proof.
- Docs: none. The mapping is not described in `docs/`, and no user-facing behaviour
  changes.
- Release: patch Changeset for `@ts-ha/core`.
- APIs/contracts/data: no `@ts-ha/shared` change, no
  `scripts/contract-inventory.json` entry, no dependency-direction edge, no new
  dependency, no barrel export, and no data migration.
