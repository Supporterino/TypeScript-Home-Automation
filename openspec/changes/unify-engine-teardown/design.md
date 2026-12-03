## Context

The teardown logic lives entirely in the `createEngine()` closure in
`packages/core/src/engine.ts`:

- `start()` is at 592-744. Its `catch` at 696-743 logs
  `"Engine startup failed — rolling back"`, then repeats eight teardown calls in
  bare `try`/`catch` blocks (699-738) that swallow failures without logging. It
  clears `started` and `engineStartedRef.started`, emits readiness, and re-throws
  the original error.
- `stop()` is at 746-787. It defines `safe()` inline (756-762), runs
  `unmark-http-started`, clears `engineStartedRef.started`, emits readiness, then
  runs the same steps plus three persistence calls, each through `safe()` with the
  label used in the `"Shutdown step failed"` log record (764-780). `started = false`
  is reset in `finally`.

The closure already holds every dependency the list needs: `manager`, `cron`,
`energyAggregator`, `deviceSources`, `serviceRegistry`, nullable `deviceRegistry`,
`stateManager`, `deviceStateStore`, `mqtt`, nullable `httpServer`,
`engineStartedRef`, and `emitReadinessIfChanged` (319-327). No import, module, or
public type changes are required.

`openspec/specs/engine/spec.md` fixes the startup and shutdown order, per-step
isolation, the `started` reset, and idempotency. Its shutdown list omits
`energyAggregator.stop()` and the device-state flush, although the code runs both;
this change documents them rather than reordering or changing behaviour.

## Goals / Non-Goals

**Goals**

- One ordered step list with one label per step, used by both `stop()` and the
  `start()` rollback path.
- `safe()` remains the only isolation wrapper and keeps the existing log record.
- Graceful-only persistence: registry save and both state flushes run only from
  `stop()`.
- Preserve the successful startup path, the `Engine`/`EngineOptions` types, the
  operator-facing log messages, and the placement of the unmark/readiness calls.

**Non-Goals**

- Reordering startup, adding phases, or changing service/device-source interfaces.
- Changing what is persisted on rollback or during graceful shutdown.
- Refactoring unrelated wiring in `createEngine()`.

## Decisions

### D1 — One step table and one runner in the `createEngine()` closure

Declare the list immediately before the returned object, after `let started = false`
(currently 570), where every captured value is in scope:

```ts
interface TeardownStep {
  readonly label: string;
  readonly run: () => void | Promise<void>;
  readonly gracefulOnly?: boolean;
}

const teardownSteps: readonly TeardownStep[] = [
  { label: "stop-automations", run: () => manager.stopAll() },
  { label: "stop-cron", run: () => cron.stopAll() },
  { label: "stop-energy-aggregator", run: () => energyAggregator.stop() },
  { label: "stop-device-sources", run: () => deviceSources.stop() },
  { label: "stop-service-plugins", run: () => serviceRegistry.stopAll() },
  { label: "save-device-registry", run: () => deviceRegistry?.save(), gracefulOnly: true },
  { label: "stop-device-registry", run: () => deviceRegistry?.stop() },
  { label: "save-state", run: () => stateManager.flush(), gracefulOnly: true },
  { label: "save-device-state", run: () => deviceStateStore.flush(), gracefulOnly: true },
  { label: "disconnect-mqtt", run: () => mqtt.disconnect() },
  { label: "stop-http", run: () => httpServer?.stop() },
];

const runTeardown = async (graceful: boolean): Promise<void> => {
  for (const step of teardownSteps) {
    if (!graceful && step.gracefulOnly) continue;
    await safe(step.run, step.label);
  }
};
```

The table order is the current code order, including the energy aggregator between
cron and device sources. The three `gracefulOnly` flags reproduce today's rollback
behaviour exactly: registry save and both flushes are skipped on rollback and run
from `stop()`.

Rejected: a module-level list (it cannot capture the closure dependencies without
injecting all twelve); two runners, one per path (the skip logic and order would
again live in two places); an inline array literal rebuilt per call (no benefit and
allocates on every stop).

### D2 — `safe()` is hoisted unchanged and stays the single wrapper

`safe(step, label)` moves from inside `stop()` to the closure next to the list. Its
body is unchanged: await the thunk, catch, log
`logger.error({ err, step: label }, "Shutdown step failed")`, and return. The
`unmark-http-started` call in `stop()` keeps using it, so that step remains isolated
too. `runTeardown()` therefore cannot throw, and the rollback path can clear its
flags and re-throw the original startup error without a second guard.

Rejected: logging inside each step thunk (it would repeat the record shape and lose
the single label source); a `safe` that re-throws (the remaining steps must run).

### D3 — Path-specific bookends stay where they are

`stop()` keeps its exact shape:

1. Return when `started` is false.
2. Log `"Stopping Home Automation Engine"`.
3. `await safe(() => httpServer?.setEngineStarted(false), "unmark-http-started")`.
4. `engineStartedRef.started = false; emitReadinessIfChanged();`.
5. `await runTeardown(true)`.
6. `finally { started = false; }`, then log `"Home Automation Engine stopped"`.

The `start()` catch keeps its shape:

1. Log `"Engine startup failed — rolling back"`.
2. `await runTeardown(false)`.
3. `started = false; engineStartedRef.started = false; emitReadinessIfChanged();`.
4. `throw err`.

Rollback still does not call `httpServer?.setEngineStarted(false)`; adding it would
change behaviour, and the request says to leave unmark placement alone. No readiness
emission moves: `stop()` emits after the unmark, and rollback emits after the last
step, as today.

### D4 — Observability and compatibility

The successful startup path, `EngineOptions`, the `Engine` interface, and the
`"Starting Home Automation Engine"`, `"Home Automation Engine is running"`,
`"Stopping Home Automation Engine"`, `"Home Automation Engine stopped"`, and
`"Engine startup failed — rolling back"` messages are untouched. The only new
records are `"Shutdown step failed"` entries from rollback steps that genuinely fail;
they carry the same `{ err, step }` fields as the stop path, so an existing log
query keeps working. Successful rollbacks emit no new records.

No new imports are needed (the existing file already has what the list uses), and no
`@ts-ha/shared` contract, `scripts/contract-inventory.json` entry, or dependency edge
changes.

### D5 — Tests

`packages/core/tests/engine.test.ts` keeps every existing case unchanged, including
`start and stop` (163-238), `startup rollback` (242-275), device-source shutdown and
rollback (586-621), and readiness (362-389). New cases go into those describes:

1. **Rollback step isolation.** Mock `engine.devices.stop` to reject, make
   `mqtt.connect` reject, and assert `start()` re-throws the connect error,
   `mqtt.disconnect` is still called once, and a second `start()` with a resolving
   connect succeeds.
2. **Rollback failure is logged.** Build the engine with a test-double logger whose
   `child()` returns itself and whose `error()` records its arguments; make
   `engine.devices.stop` reject; assert one record has the message
   `"Shutdown step failed"` and `{ step: "stop-device-sources" }`.
3. **Rollback skips persistence.** Spy `engine.state.flush` without letting it fail,
   make `mqtt.connect` reject, and assert the spy was never called.
4. **Graceful flush ordering.** Spy `engine.manager.stopAll`, `engine.energy.stop`,
   `engine.devices.stop`, `engine.services.stopAll`, `engine.state.flush`, and
   `engine.mqtt.disconnect` onto a shared order array; after `stop()`, assert the
   order follows the table and that `state.flush` precedes `disconnect`.
5. **A real flush failure does not block shutdown.** Mock `engine.state.flush` to
   reject, assert `stop()` resolves, `mqtt.disconnect` was called, and a subsequent
   `start()` runs again.

The existing isolation case at 217 mocks `engine.state.save`, but `stop()` calls
`flush()`, so it passes without a step actually throwing. It is left untouched per
the acceptance criteria; case 5 covers the intent with a rejecting `flush()`.

For case 2, the fake logger only needs `child`, `info`, `warn`, `debug`, `error`,
and `trace`; `child()` returns the same object and only `error()` captures, matching
the `as unknown as Logger` test-double pattern already used in
`packages/core/tests/cached-json-client.test.ts:36-48`.

## Contract Changes

None. The change is internal to `@ts-ha/core`; it adds no exported symbol and
touches no shared contract, HTTP API, event payload, or persisted format.

## Risks / Trade-offs

- **New rollback log volume.** A failed rollback step now emits
  `"Shutdown step failed"` where the old bare `catch` was silent. This is the point
  of the change and reuses the message operators already know; a startup failure
  with several broken dependencies can now produce several error records.
- **Structural test gap.** "The list exists once" is enforced by code structure, not
  by a runtime assertion. The ordering and isolation cases prove the runner is used
  and ordered; a future author could still add a separate teardown call, which a
  reviewer must catch.
- **Device-state flush is not observable from `Engine`.** `deviceStateStore` is not
  on the public interface, so the ordering case observes `state.flush` versus
  `mqtt.disconnect`; the device-state flush stays covered by the shared table and the
  existing device-state store suite rather than by an engine spy.
- **Spec list now includes two existing steps.** The shutdown requirement gains the
  energy-aggregator stop and device-state flush that the code already runs. This
  documents current behaviour and does not reorder anything, but it is a spec change
  beyond the literal duplication removal and is called out for review.
- **Existing weak isolation test.** `engine.test.ts:217` does not exercise a failing
  step because it mocks `save` instead of `flush`. It is deliberately not modified;
  the new rejecting-`flush` case supplies the missing proof.
- **Automation stop order is not restated here.** `AutomationManager.stopAll()`
  iterates `records` in insertion order (`packages/core/src/automation-manager.ts:696`),
  while `openspec/specs/automations/spec.md` (step 7 of the `stopAll()` contract) and
  the current `openspec/specs/engine/spec.md` say "reverse registration order". The
  shutdown scenario therefore describes the automation stop as one labelled step and
  leaves its internal ordering to the automations capability, rather than asserting a
  rule the code does not meet. Reconciling the two is a separate change: implement
  reverse iteration in `stopAll()` with a test, or amend the automations requirement.

## Migration Plan

No data or API migration. A restart begins from the same persisted state, and
rolling back the code restores the previous two-copy behaviour. The patch Changeset
for `@ts-ha/core` records the internal refactor.

## Open Questions

None. The request fixes the order, the graceful-only set, the log message, and the
bookend placement; the assumption that the spec's omitted energy and device-state
steps should be documented while touching the requirement is recorded above.
