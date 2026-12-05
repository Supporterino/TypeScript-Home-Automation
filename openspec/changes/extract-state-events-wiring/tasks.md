## 1. State event wiring module

- [ ] 1.1 Add `packages/core/src/events/state-events.ts` exporting `wireStateEvents(state: StateManager, events: EventBus): () => void`. Register one handler with `state.onAnyChange` and return a function that calls `state.offAnyChange` with that handler. Move the mapping verbatim in the existing order: `AUTOMATION_ENABLED_PREFIX` → `{ category: "automation", name, enabled: Boolean(newValue) }`; `ROOM_PREFIX` → `{ category: "room", id, room: (newValue as Room | undefined) ?? null }`; `ROOM_ASSIGNMENT_PREFIX` → `{ category: "room_membership", qualifiedId, roomId: (newValue as string | undefined) ?? null }`; `WALL_PREFIX` → `{ category: "wall", name, kind }` with `kind` `created` when `oldValue === undefined`, `deleted` when `newValue === undefined`, otherwise `updated`; `isReservedStateKey(key)` → no event; otherwise `{ category: "state", key, value: newValue, previous: oldValue }`. Import the prefixes and predicate from their existing declaration sites, use `import type` for `Room` and `.js` relative imports, and do not export the helper from `packages/core/src/index.ts`. Verify with `bun run typecheck`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/events/state-events.ts

- [ ] 1.2 Add `packages/core/tests/state-events.test.ts` using `bun:test`, a module-level silent pino logger, `new StateManager(logger, { persist: false })`, and a real `EventBus` with a collector array subscribed through `events.subscribe`. Write reserved keys only through `setInternal` / `deleteInternal`. Cover: an ordinary key → one `state` event with `{ key, value, previous }`; automation enabled → one `automation` event including `Boolean(1) === true`; a room write and a room delete → `room` with the room object and with `null`; a room-assignment write and delete → `room_membership` with the room id and with `null`; a first wall write, a second write with a different profile, and a delete → `created`, `updated`, `deleted`; an unmapped reserved key such as `$internal:hidden:zigbee:0xaaa` → no event; after calling the returned unsubscribe, an ordinary key change emits nothing; and a separately registered `onAnyChange` listener still fires after that unsubscribe. Assert full object equality, use at most two `describe` levels, and start test names with a verb. Verify with `bun test packages/core/tests/state-events.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/tests/state-events.test.ts

## 2. Engine wiring

- [ ] 2.1 In `packages/core/src/engine.ts`, replace the inline `stateManager.onAnyChange(...)` block with one `wireStateEvents(stateManager, eventBus);` call at the same point, before the readiness wiring. Import the helper from `./events/state-events.js`. Remove the imports the block made unused: `AUTOMATION_ENABLED_PREFIX` from `automation-manager`, `ROOM_ASSIGNMENT_PREFIX`, `ROOM_PREFIX`, and `type Room` from `room-manager`, `isReservedStateKey` from `state/state-manager`, and `WALL_PREFIX` from `wall-manager`, keeping the manager and `StateManagerOptions` imports. Do not change when the subscription is installed or kept. Verify with `bun run typecheck`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/src/engine.ts

## 3. Release and verification

- [ ] 3.1 Add a patch Changeset for `@ts-ha/core` describing the internal state-event wiring extraction, confirming no public API, event payload, configuration, or dependency change, and listing only `@ts-ha/core`.
  - repo: ts-ha
  - deps: none
  - touches: .changeset/*.md

- [ ] 3.2 Run `bun test packages/core/tests/state-events.test.ts packages/core/tests/event-stream.test.ts packages/core/tests/http-server.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test`. Confirm `packages/core/src/engine.ts` contains no `startsWith` check for `AUTOMATION_ENABLED_PREFIX`, `ROOM_PREFIX`, `ROOM_ASSIGNMENT_PREFIX`, or `WALL_PREFIX`, that `wireStateEvents` and `events/state-events.ts` are absent from `packages/core/src/index.ts` and `scripts/contract-inventory.json`, and that the existing `engine.test.ts` mapping assertions pass unchanged. Fix findings only inside the touched files.
  - repo: ts-ha
  - deps: 1.2, 2.1, 3.1
  - touches: packages/core/src/events/state-events.ts, packages/core/src/engine.ts, packages/core/tests/state-events.test.ts, .changeset/*.md
