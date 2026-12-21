# state-event-wiring Specification

## Purpose

TBD - created by archiving change extract-state-events-wiring. Update Purpose after archive.

## Requirements

### Requirement: State Event Wiring Helper

`@ts-ha/core` MUST provide one internal helper
`wireStateEvents(state: StateManager, events: EventBus): () => void` in
`packages/core/src/events/state-events.ts`. It MUST subscribe to the state store's
change notifications, emit typed events through the given `EventBus`, and return a
function that removes only that subscription with `state.offAnyChange`.

#### Scenario: Unsubscribing stops delivery

- **WHEN** the function returned by `wireStateEvents` is called and a non-reserved
  state key is then set
- **THEN** no event is emitted for that change

#### Scenario: Unsubscribing leaves other listeners registered

- **WHEN** a second global state listener is registered, the helper's unsubscribe is
  called, and a non-reserved state key is then set
- **THEN** the second listener still receives the change

### Requirement: Engine Installs the State Event Wiring

`createEngine()` MUST install `wireStateEvents(stateManager, eventBus)` once,
eagerly at creation and before the readiness wiring, and MUST keep the
subscription for the engine's lifetime. The call MUST live in
`packages/core/src/engine-wiring.ts` inside `buildEngineWiring()`, not in
`packages/core/src/engine.ts`.

#### Scenario: The engine delegates the mapping to the helper

- **WHEN** `packages/core/src/engine-wiring.ts` and
  `packages/core/src/engine.ts` are inspected
- **THEN** `engine-wiring.ts` calls `wireStateEvents(stateManager, eventBus)`
  once and `engine.ts` contains no `wireStateEvents` call

#### Scenario: The engine installs the state event wiring eagerly when created

- **WHEN** `createEngine()` is called and a non-reserved state key is then set
- **THEN** the engine's event stream emits the corresponding `state` event

### Requirement: Helper Stays Internal

The helper MUST stay internal to `@ts-ha/core`. It MUST NOT be exported from
`packages/core/src/index.ts`, MUST NOT become a `@ts-ha/shared` contract, and MUST NOT
add a dependency-direction edge or a new dependency.

#### Scenario: The helper is absent from the public surface

- **WHEN** `packages/core/src/index.ts` and `scripts/contract-inventory.json` are
  inspected
- **THEN** neither lists `wireStateEvents` or `events/state-events.ts`

### Requirement: Reserved Namespace Category Mapping

A state change inside the reserved internal namespace MUST emit exactly one event in
its typed category: `AUTOMATION_ENABLED_PREFIX` → `automation`, `ROOM_PREFIX` → `room`,
`ROOM_ASSIGNMENT_PREFIX` → `room_membership`, and `WALL_PREFIX` → `wall`. Any other
reserved key MUST emit no event. The checks MUST run in that order, before the generic
reserved-namespace check.

#### Scenario: An automation enabled flag maps to the automation category

- **WHEN** `$internal:automation-enabled:my-automation` is written
- **THEN** the only event emitted has category `automation`

#### Scenario: A room definition maps to the room category

- **WHEN** `$internal:room:kitchen` is written
- **THEN** the only event emitted has category `room`

#### Scenario: A room assignment maps to the room membership category

- **WHEN** `$internal:room-assignment:zigbee:0xaaa` is written
- **THEN** the only event emitted has category `room_membership`

#### Scenario: A wall profile maps to the wall category

- **WHEN** `$internal:wall:living-room` is written
- **THEN** the only event emitted has category `wall`

#### Scenario: An unmapped reserved key emits nothing

- **WHEN** a reserved key with no typed category, for example
  `$internal:hidden:zigbee:0xaaa`, is written
- **THEN** no event is emitted, and in particular no `state` event

### Requirement: Typed Event Payloads

Each typed event MUST keep its existing payload fields: `automation` carries `name` and
`enabled: Boolean(newValue)`; `room` carries `id` and
`room: (newValue as Room | undefined) ?? null`; `room_membership` carries `qualifiedId`
and `roomId: (newValue as string | undefined) ?? null`; `state` carries `key`,
`value: newValue`, and `previous: oldValue`.

#### Scenario: An ordinary state key carries value and previous

- **WHEN** the non-reserved key `night_mode` is set to `true`
- **THEN** exactly one event is emitted:
  `{ category: "state", key: "night_mode", value: true, previous: undefined }`

#### Scenario: Automation enabled is coerced with Boolean

- **WHEN** `$internal:automation-enabled:my-automation` is written with the truthy
  non-boolean value `1`
- **THEN** exactly one event is emitted:
  `{ category: "automation", name: "my-automation", enabled: true }`

#### Scenario: A room definition carries the room object

- **WHEN** `$internal:room:kitchen` is written with
  `{ id: "kitchen", name: "Kitchen" }`
- **THEN** exactly one event is emitted:
  `{ category: "room", id: "kitchen", room: { id: "kitchen", name: "Kitchen" } }`

#### Scenario: A deleted room carries a null room

- **WHEN** the existing reserved key `$internal:room:kitchen` is deleted
- **THEN** exactly one event is emitted:
  `{ category: "room", id: "kitchen", room: null }`

#### Scenario: A room assignment carries the room id

- **WHEN** `$internal:room-assignment:zigbee:0xaaa` is written with `"kitchen"`
- **THEN** exactly one event is emitted:
  `{ category: "room_membership", qualifiedId: "zigbee:0xaaa", roomId: "kitchen" }`

#### Scenario: An unassigned device carries a null room id

- **WHEN** the existing reserved key `$internal:room-assignment:zigbee:0xaaa` is
  deleted
- **THEN** exactly one event is emitted:
  `{ category: "room_membership", qualifiedId: "zigbee:0xaaa", roomId: null }`

### Requirement: Wall Change Kind

A `wall` event MUST derive `kind` from the change notification: `created` when
`oldValue === undefined`, `deleted` when `newValue === undefined`, and `updated`
otherwise. The event MUST carry the profile `name` and that `kind`.

#### Scenario: A newly written wall profile is a created event

- **WHEN** `$internal:wall:living-room` is written for the first time
- **THEN** exactly one event is emitted:
  `{ category: "wall", name: "living-room", kind: "created" }`

#### Scenario: A changed wall profile is an updated event

- **WHEN** `$internal:wall:living-room` is written again with a different profile
- **THEN** exactly one event is emitted:
  `{ category: "wall", name: "living-room", kind: "updated" }`

#### Scenario: A deleted wall profile is a deleted event

- **WHEN** the existing reserved key `$internal:wall:living-room` is deleted
- **THEN** exactly one event is emitted:
  `{ category: "wall", name: "living-room", kind: "deleted" }`

### Requirement: Imported Namespace Constants

The namespace prefixes and the reserved-namespace predicate MUST be imported from their
existing declaration sites: `automation-manager`, `room-manager`, `wall-manager`, and
`state/state-manager`. They MUST NOT be re-declared in
`packages/core/src/events/state-events.ts`.

#### Scenario: The helper imports the prefix constants

- **WHEN** `packages/core/src/events/state-events.ts` is inspected
- **THEN** `AUTOMATION_ENABLED_PREFIX`, `ROOM_PREFIX`, `ROOM_ASSIGNMENT_PREFIX`,
  `WALL_PREFIX`, and `isReservedStateKey` are imported from those modules and no
  prefix or predicate is declared locally

### Requirement: State Mapping Stays Out of Engine and Wiring Modules

Neither `packages/core/src/engine.ts` nor `packages/core/src/engine-wiring.ts`
MUST contain the state-to-event mapping. Neither MUST call `startsWith` with
`AUTOMATION_ENABLED_PREFIX`, `ROOM_PREFIX`, `ROOM_ASSIGNMENT_PREFIX`, or
`WALL_PREFIX`, nor reference `isReservedStateKey` or `onAnyChange`.

#### Scenario: The mapping remains only in the helper

- **WHEN** `packages/core/src/engine.ts` and
  `packages/core/src/engine-wiring.ts` are inspected
- **THEN** neither contains `AUTOMATION_ENABLED_PREFIX`, `ROOM_PREFIX`,
  `ROOM_ASSIGNMENT_PREFIX`, `WALL_PREFIX`, `isReservedStateKey`, or
  `onAnyChange`
