## MODIFIED Requirements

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

## ADDED Requirements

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
