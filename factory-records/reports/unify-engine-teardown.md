# unify-engine-teardown: done

The requester wants createEngine()'s startup-failure rollback and its graceful stop() to share a single ordered teardown sequence in packages/core/src/engine.ts instead of the current duplicated step list. Each step stays isolated by the existing safe() wrapper so a failure is logged as "Shutdown step failed" and later steps still run; the persistence steps remain graceful-only (registry save plus both state flushes); the existing order and operator-facing log messages are preserved; and the started flag is still cleared in a finally so a partially torn-down engine never reports started. httpServer.setEngineStarted(false) and the readiness emission stay where they are in each path, and the successful startup path, EngineOptions, the Engine shape and unrelated createEngine() wiring are untouched.

## Branches (local only; nothing was pushed)

- ts-ha: `change/unify-engine-teardown` at 11fa1746c500 (10 commits)
- AI repo: `change/unify-engine-teardown` (archive commit 11fa1746c500)

## Tasks

- [x] 1.1 (ts-ha, task): In `packages/core/src/engine.ts`, hoist `safe(step, label)` from `stop()` to the `createEngine()` closure with its current body and `"Shutdown step failed"` log record unchanged. Declare one ordered `teardownSteps` table with labels `stop-automations`, `stop-cron`, `stop-energy-aggregator`, `stop-device-sources`, `stop-service-plugins`, `save-device-registry`, `stop-device-registry`, `save-state`, `save-device-state`, `disconnect-mqtt`, `stop-http`; mark `save-device-registry`, `save-state`, and `save-device-state` as graceful-only. Add `runTeardown(graceful: boolean)` that skips graceful-only steps when `graceful` is false and awaits every remaining step through `safe()`. Replace the eight bare `try`/`catch` calls in the `start()` catch with `await runTeardown(false)`, then clear `started` and `engineStartedRef.started`, call `emitReadinessIfChanged()`, and re-throw the original error. Replace the step calls in `stop()` with `await runTeardown(true)`, keeping `safe(httpServer?.setEngineStarted(false), "unmark-http-started")`, the readiness emission, and the `finally { started = false; }` exactly where they are. Do not change the successful startup path, `EngineOptions`, the `Engine` interface, any log message, or any import. Verify with `bun test packages/core/tests/engine.test.ts --conditions=development`. — 1 failed attempt
- [x] 2.1 (ts-ha, task): Extend `packages/core/tests/engine.test.ts` without modifying existing cases. Add: a rollback-isolation case where `engine.devices.stop` rejects and `mqtt.connect` rejects, asserting the original error is re-thrown, `mqtt.disconnect` is still called, and a later `start()` succeeds; a rollback-log case using a test-double logger (`child()` returns itself, `error()` captures) asserting `"Shutdown step failed"` with `{ step: "stop-device-sources" }`; a rollback-persistence case spying `engine.state.flush` and asserting it is not called; a graceful-order case recording `manager.stopAll`, `energy.stop`, `devices.stop`, `services.stopAll`, `state.flush`, and `mqtt.disconnect` and asserting the table order with `state.flush` before `disconnect`; and a real-failure case mocking `engine.state.flush` to reject, asserting `stop()` resolves, MQTT disconnects, and the engine starts again. Follow the existing `bun:test`, silent-pino, instance-method `mock()` conventions. Verify with `bun test packages/core/tests/engine.test.ts --conditions=development`.
- [x] 3.1 (ts-ha, task): Add a patch Changeset under `.changeset/*.md` listing only `@ts-ha/core` and describing the shared ordered teardown: startup rollback and graceful stop now use one labelled sequence, rollback failures log `"Shutdown step failed"`, graceful persistence is unchanged, and no public API, configuration, persistence format, or dependency changes. — 1 failed attempt
- [x] 3.2 (ts-ha, task): Run `bun run typecheck && bun run check:ci && bun run test` and fix only regressions caused by this change in the listed files. Confirm `createEngine()` declares the teardown list once, neither the `start()` catch nor `stop()` repeats a step, and no new import or exported symbol was added.
- [x] fix-ts-ha-1-1 (ts-ha, review-fix): Fix review finding (packages/core/tests/engine.test.ts:422): The scenario requires the device-registry save and the device-state flush to be skipped too. If a future edit drops grac
- [x] fix-ts-ha-1-2 (ts-ha, review-fix): Fix review finding (packages/core/tests/engine.test.ts:260): The new 'Device sources stop after automations and before services' scenario additionally requires the device registry s
- [x] test-ts-ha (ts-ha, test): Ensure every scenario of ts-ha has a test
- [x] suite-ts-ha-1 (ts-ha, suite-fix): Fix the full-suite failures in ts-ha

## Spec

Archived as `openspec/changes/archive/2026-12-03-unify-engine-teardown`.

## Review findings

- review:ts-ha: [nice] openspec/changes/unify-engine-teardown/specs/engine/spec.md:7 stop() also runs the path-specific unmark-http-started bookend before the shared table, and rollback deliberately does not call httpServer?.setEngineStarted(false). As written, the requirement implies rollback runs every stop() step except persistence, which the code does not do.
- review:ts-ha: [nice] packages/core/tests/engine.test.ts:275 engine.start() has already started the real EnergyAggregator interval; replacing engine.energy.stop prevents the table from clearing it, so the 60s sampler and the device-source subscriptions stay alive for the rest of the test process. The same pattern appears in the test starting at line 659.

## Risks and things not checked

- design: Ordering constraints that were in requirement prose now live in scenarios; their normative test coverage is unchanged, but reviewers should confirm the scenario wording carries the full intended order.
- design: No intent, scope, task, or design changed; only the spec requirement/scenario layout changed to satisfy the length warning.
- context-packs: Shell was unavailable in this session, so line numbers in the packs are hints from the current tree and may drift once task 1.1 is applied.
- context-packs: Pack 2.1 case 2 depends on the fake logger supporting every method createEngine calls during construction; if the double misses one, the test will throw rather than assert.
- context-packs: No existing .factory/context packs were present to match a house format; the four files share a consistent structure I chose.
- 1.1: The task pack assigned test additions to task 2.1; these tests mirror that task and could conflict or duplicate if 2.1 runs separately against the same test file.
- 1.1: `bun run --filter @ts-ha/core typecheck` was blocked by a Loomwright hook ('script typecheck expands into itself'); verified types directly with `bunx tsc --noEmit -p packages/core/tsconfig.json` instead.
- 2.1: The five cases were not introduced by this diff; they were committed in HEAD from task 1.1. This change only strengthens them. If the pipeline expects the test file to differ from HEAD by adding the cases wholesale, that expectation is already satisfied by HEAD.
- 2.1: The workspace-level `bun run typecheck` script is blocked by Loomwright ('expands into itself'), so I ran `tsc --noEmit` for packages/core directly; only core test code changed.
- 2.1: No production code was modified.
- 3.1: The extra test is not named in the task's `touches`; it is within the allowed test-file scope and matches prior changeset tasks in this repo.
- 3.1: Repo-level `test:affected` will keep failing for any changeset/docs-only diff; a package.json script fix is out of scope.
- 3.1: Full workspace typecheck/test not run; core typecheck, engine tests, format and check:ci were run, and the factory runs the full gates.
- 3.2: Root `bun run typecheck` and `bun run test` are blocked by the Loomwright wrapper in this session; I validated their constituent commands instead. CI running the root scripts directly should behave identically.
- 3.2: Ran `@ts-ha/web-ui build:web-ui` to satisfy web-ui's `pretypecheck`; it wrote only gitignored generated assets under packages/web-ui/src/assets (git status stays clean).
- review:ts-ha: Gates and tests were not run in this session (shell blocked); I relied on the factory run record for passing typecheck/check:ci/test.
- review:ts-ha: The startup-order scenario predates this change and omits device-state load, energy start, and device-event wiring; code and scenario do not contradict but the scenario is not a complete list.
- review:ts-ha: openspec/specs/automations/spec.md still says AutomationManager.stopAll() runs in reverse registration order while the code iterates insertion order; design.md defers this to a separate change, and this change's engine spec no longer restates the rule.
- fix-ts-ha-1-1: `bun run typecheck` and `bun run test` are blocked by Loomwright ('script expands into itself'); ran the core package tsc directly and the full core test suite instead.
- fix-ts-ha-1-1: Only the test file changed; no runtime behavior touched.
- fix-ts-ha-1-2: The Loomwright guard blocked `bun run test` and `bun run --filter @ts-ha/core typecheck` ("script expands into itself"), so the full workspace test suite was not run locally; I ran the affected engine test file and `tsc --noEmit -p packages/core/tsconfig.json` directly, plus format:check and check:ci, all passing.
- fix-ts-ha-1-2: Device-state ordering is verified via a prototype spy on DeviceStateStore.flush; it is restored after the test, but it would be affected if another test in the same file mutated that prototype concurrently (tests in this file run sequentially).
- test-ts-ha: Full workspace gate commands `bun run test`/`bun run typecheck` are blocked by the factory ('script expands into itself'); I ran `bun test --conditions=development` in packages/core (1525 pass), core `tsc --noEmit`, targeted Biome checks, and both guard scripts successfully.
- test-ts-ha: One new engine test replaces internal methods (state.load, deviceRegistry load/start/save/stop, devices.start, discoverAndRegister) to observe ordering; it asserts sequencing, not the replaced implementations.
- test-ts-ha: Poll-timer shutdown test relies on Bun fake timers and a mocked Shelly service; source-level timer cancellation is also covered by device-source-nanoleaf.test.ts.
- suite-ts-ha-1: Loomwright blocked invoking `bun run typecheck` and `bun run test` directly ('script expands into itself'), so I ran the underlying commands per package (tsc --noEmit per package + docs/examples, and bun test --conditions=development per package). All passed.
- suite-ts-ha-1: web-ui typecheck initially failed only because the gitignored generated assets (src/assets/manifest.js, icon-svg.js) were absent; `bun run build:web-ui` regenerated them and tsc then passed. Unrelated to this change.
- suite-ts-ha-1: Verified format:check and check:ci pass after the edit, and a full core suite run leaves no artifact.

## Usage

Total: 24.11M tokens (21.72M cache read, 78.7k out) · cost n/a over 17 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-ts-ha | 8.51M | 35% | cost n/a |
| reviewer | 6.57M | 27% | cost n/a |
| tester | 4.34M | 18% | cost n/a |
| architect | 4.04M | 17% | cost n/a |
| explorer | 632.7k | 3% | cost n/a |
| orchestrator | 17.6k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:ts-ha | 6.57M | 27% | cost n/a |
| test-ts-ha | 4.34M | 18% | cost n/a |
| design | 2.58M | 11% | cost n/a |
| 1.1 | 1.86M | 8% | cost n/a |
| 3.1 | 1.44M | 6% | cost n/a |
| fix-ts-ha-1-2 | 1.35M | 6% | cost n/a |
| suite-ts-ha-1 | 1.23M | 5% | cost n/a |
| context-packs | 1.18M | 5% | cost n/a |
| fix-ts-ha-1-1 | 1.07M | 4% | cost n/a |
| 2.1 | 979.8k | 4% | cost n/a |
| explore:ts-ha | 632.7k | 3% | cost n/a |
| 3.2 | 583.7k | 2% | cost n/a |
| reword | 281.0k | 1% | cost n/a |
| intake | 17.6k | 0% | cost n/a |

Top consumers: review:ts-ha (6.57M), test-ts-ha (4.34M), design (2.58M), 1.1 (1.86M), 3.1 (1.44M).
Retry overhead: 2.75M tokens (11%).
Wasted re-reads of unchanged files: 43.
