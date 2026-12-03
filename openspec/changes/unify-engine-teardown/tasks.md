## 1. Shared teardown sequence

- [ ] 1.1 In `packages/core/src/engine.ts`, hoist `safe(step, label)` from `stop()` to the `createEngine()` closure with its current body and `"Shutdown step failed"` log record unchanged. Declare one ordered `teardownSteps` table with labels `stop-automations`, `stop-cron`, `stop-energy-aggregator`, `stop-device-sources`, `stop-service-plugins`, `save-device-registry`, `stop-device-registry`, `save-state`, `save-device-state`, `disconnect-mqtt`, `stop-http`; mark `save-device-registry`, `save-state`, and `save-device-state` as graceful-only. Add `runTeardown(graceful: boolean)` that skips graceful-only steps when `graceful` is false and awaits every remaining step through `safe()`. Replace the eight bare `try`/`catch` calls in the `start()` catch with `await runTeardown(false)`, then clear `started` and `engineStartedRef.started`, call `emitReadinessIfChanged()`, and re-throw the original error. Replace the step calls in `stop()` with `await runTeardown(true)`, keeping `safe(httpServer?.setEngineStarted(false), "unmark-http-started")`, the readiness emission, and the `finally { started = false; }` exactly where they are. Do not change the successful startup path, `EngineOptions`, the `Engine` interface, any log message, or any import. Verify with `bun test packages/core/tests/engine.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/engine.ts

## 2. Regression tests

- [ ] 2.1 Extend `packages/core/tests/engine.test.ts` without modifying existing cases. Add: a rollback-isolation case where `engine.devices.stop` rejects and `mqtt.connect` rejects, asserting the original error is re-thrown, `mqtt.disconnect` is still called, and a later `start()` succeeds; a rollback-log case using a test-double logger (`child()` returns itself, `error()` captures) asserting `"Shutdown step failed"` with `{ step: "stop-device-sources" }`; a rollback-persistence case spying `engine.state.flush` and asserting it is not called; a graceful-order case recording `manager.stopAll`, `energy.stop`, `devices.stop`, `services.stopAll`, `state.flush`, and `mqtt.disconnect` and asserting the table order with `state.flush` before `disconnect`; and a real-failure case mocking `engine.state.flush` to reject, asserting `stop()` resolves, MQTT disconnects, and the engine starts again. Follow the existing `bun:test`, silent-pino, instance-method `mock()` conventions. Verify with `bun test packages/core/tests/engine.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/tests/engine.test.ts

## 3. Release and verification

- [ ] 3.1 Add a patch Changeset under `.changeset/*.md` listing only `@ts-ha/core` and describing the shared ordered teardown: startup rollback and graceful stop now use one labelled sequence, rollback failures log `"Shutdown step failed"`, graceful persistence is unchanged, and no public API, configuration, persistence format, or dependency changes.
  - repo: ts-ha
  - deps: 1.1, 2.1
  - touches: .changeset/*.md

- [ ] 3.2 Run `bun run typecheck && bun run check:ci && bun run test` and fix only regressions caused by this change in the listed files. Confirm `createEngine()` declares the teardown list once, neither the `start()` catch nor `stop()` repeats a step, and no new import or exported symbol was added.
  - repo: ts-ha
  - deps: 3.1
  - touches: packages/core/src/engine.ts, packages/core/tests/engine.test.ts, .changeset/*.md
