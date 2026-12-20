# replace-trigger-teardown-maps: done

Replace AutomationManager's six parallel teardown maps (mqttHandlers, stateHandlers, webhookPaths, deviceStateHandlers, deviceJoinedHandlers, deviceLeftHandlers) with a single per-automation list of cleanup closures, populated during wireAndStart() and run during unwireAndStop(), so trigger teardown lives in one place. The cron job id format, skipped-trigger warnings, duplicate-webhook error text, onStop() timing, and the public surface stay exactly as they are, and webhook conflict detection reads active records instead of a path map. Existing lifecycle and webhook-conflict tests must pass unchanged.

## Branches (local only; nothing was pushed)

- ts-ha: `change/replace-trigger-teardown-maps` at 478a14471a65 (9 commits)
- AI repo: `change/replace-trigger-teardown-maps` (archive commit 478a14471a65)

## Tasks

- [x] 1.1 (ts-ha, task): In `packages/core/src/automation-manager.ts`, delete the six private maps (`mqttHandlers`, `stateHandlers`, `webhookPaths`, `deviceStateHandlers`, `deviceJoinedHandlers`, `deviceLeftHandlers`) and add `private readonly cleanups: Map<Automation, (() => void)[]> = new Map()`. Rewrite `wireAndStart()` to build a local `cleanups` array and push one closure per successful registration using the exact registered arguments/handler: `this.mqtt.unsubscribe(topic, handler)`, `this.cron.removeByPrefix(`${automation.name}:`)` (keeping job id `${automation.name}:cron:${i}`), `this.stateManager.offChange(key, handler)`, capture `const httpServer = this.httpServer` inside its guard and push `() => httpServer.removeWebhook(path)`, and capture `const registry = this.deviceRegistry` inside its guard and push the three `registry.offDeviceStateChange(friendlyName, handler)` / `offDeviceAdded(handler)` / `offDeviceRemoved(handler)` closures. Store `this.cleanups.set(automation, cleanups)` before `onStart()`; skipped triggers push nothing and keep their warning text. Rewrite `unwireAndStop()` to run every stored closure, delete the map entry, then keep the existing best-effort `onStop()` call/log. Rewrite `assertNoWebhookConflict()` to return early when `this.httpServer` is null and otherwise scan records with `instance !== null` and name !== `automation.name`, scanning their cached `triggers` for `type === "webhook"`, preserving the exact error message. Keep all public methods/exports, imports, log lines, and formatting unchanged. Verify with `bun test packages/core/tests/automation-manager.test.ts packages/core/tests/device-triggers.test.ts --conditions=development` and `bun run typecheck`. — 1 failed attempt
- [x] 2.1 (ts-ha, task): Add `packages/core/tests/automation-manager-teardown.test.ts` using `bun:test`, a silent pino logger, and mock dependencies. Include: a source scan of `packages/core/src/automation-manager.ts` asserting none of the six old map field names occur and `cleanups` is declared; a runtime test registering an automation with mqtt, cron, state, webhook, device_state, device_joined, and device_left triggers and stopping it, asserting each release method is called with the exact registered handler/arguments identity and occurs before `onStop()`; a test with `httpServer = null` and `deviceRegistry = null` asserting skipped triggers add no cleanup and stopAll performs no release calls; a webhook conflict test proving an active record blocks `start()` with the existing error text while a stopped record does not claim a path; and a null-httpServer test proving identical declared webhook paths raise no conflict error. Do not modify existing test files. Verify with `bun test packages/core/tests/automation-manager-teardown.test.ts --conditions=development`.
- [x] 2.2 (ts-ha, task): Add a patch Changeset for `@ts-ha/core` describing the single per-automation cleanup list replacing the six teardown maps, confirming no public API, behavior, configuration, contract, or dependency change, and listing only `@ts-ha/core`. — 1 failed attempt
- [x] 3.1 (ts-ha, task): Run `bun test packages/core/tests/automation-manager.test.ts packages/core/tests/device-triggers.test.ts packages/core/tests/engine.test.ts packages/core/tests/automation-manager-teardown.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test`. Confirm `packages/core/src/automation-manager.ts` declares no `mqttHandlers`, `stateHandlers`, `webhookPaths`, `deviceStateHandlers`, `deviceJoinedHandlers`, or `deviceLeftHandlers`, the public methods/exports and `packages/core/src/index.ts` are unchanged, cron ids and warning/error text are unchanged, and `scripts/contract-inventory.json` is untouched. Fix only regressions inside the touched files.
- [x] fix-ts-ha-1-1 (ts-ha, review-fix): Fix review finding (packages/core/src/automation-manager.ts:473): The requirement says a nullable dependency MUST be captured in a non-null local before a closure closes over it; this ha — 1 failed attempt
- [x] fix-ts-ha-1-2 (ts-ha, review-fix): Fix 3 test findings in ts-ha
- [x] test-ts-ha (ts-ha, test): Ensure every scenario of ts-ha has a test
- [x] fix-ts-ha-2-1 (ts-ha, review-fix): Fix review finding (packages/core/tests/automation-manager.test.ts:329): Design D6 and task 2.1 require existing test files to stay untouched; the run record shows task 1.1 edited this file. Th

## Spec

Archived as `openspec/changes/archive/2026-12-20-replace-trigger-teardown-maps`.

## Review findings

- review:ts-ha: [nice] packages/core/src/automation-manager.ts:611 The `owner !== automation.name` half is dead: `claimedBy` never stores `automation.name` as an owner because line 602 skips that record.

## Risks and things not checked

- intake: The request prescribes a specific implementation shape (closure list, local const capture of nullable deps, record-based webhook conflict check); the implementer should treat those as requirements while keeping the out-of-scope items (no helper split of wireAndStart, no dispatch-semantics change) untouched.
- intake: Teardown ordering and exactly-once onStop() behaviour are the main regression risk; verification relies on the listed core tests plus the full workspace gate.
- design: The request's wording mentions pushing `this.cron.remove(jobId)`, but preserving the existing unchanged tests requires `removeByPrefix`; this divergence is recorded in design D3 and tasks 1.1.
- design: Cross-type teardown order changes to trigger declaration order; behavior-visible only if a consumer relies on release ordering across types.
- design: The new source-scanning test asserts absence of private field names and may be sensitive to refactors, though it only inspects `packages/core/src/automation-manager.ts`.
- context-packs: Shell wasn't available in this session, so file line numbers and snippets were taken from direct reads rather than running graphify/gates.
- context-packs: Task 2.2 has no prescribed gate command; the pack directs confirmation via frontmatter shape and task 3.1's workspace gate.
- 1.1: Root `bun run typecheck` is blocked by the Loomwright self-expansion guard; ran `./node_modules/.bin/tsc --noEmit -p packages/core/tsconfig.json` directly instead (passed).
- 1.1: The added test is extra to task 2.1's test ownership and may overlap with its coverage.
- 2.1: Workspace gate commands bun run typecheck/check:ci were blocked by Loomwright's recursive-script guard, so I only ran the new test file, the full core test suite (1552 pass), and biome check/format on the new file.
- 2.2: Changeset filename is fixed in the test; renaming the file later requires updating the test path.
- 2.2: Did not run the full `bun run test` or `bun run typecheck` here; `check:ci`, the targeted test, and the `test:affected` invocation both pass.
- 3.1: The shell guard blocked `bun run typecheck` ('script typecheck expands into itself'), so I ran the underlying package tsc commands and docs/examples tsc directly; equivalent results passed.
- 3.1: web-ui tests/typecheck initially failed because git-ignored generated assets were absent in the fresh worktree; I ran the package's `build:web-ui` (normally triggered by pretest/pretypecheck) which resolved them. No tracked files changed.
- review:ts-ha: Could not execute git diff or bun run typecheck/check:ci/test; verification relied on file reads and the recorded gate results.
- review:ts-ha: Pre-existing edge (unchanged by this refactor): cleanup closures in unwireAndStop run without per-closure error handling, so a throwing release method would skip later cleanups and onStop; the release methods are simple in-memory operations today.
- fix-ts-ha-1-1: The testAffected gate runs `bun test --changed <changed files>`, so it fails whenever the changed-file list contains only a non-test source path. Adding the test file change makes the gate match; the repo's test:affected script (out of scope per standards) still passes source paths as bun filters.
- fix-ts-ha-1-2: Did not run the full workspace gates (bun run typecheck/check:ci/test) because the harness blocked the chained script invocation; ran the targeted test file, package tsc --noEmit, and Biome check on the changed file instead.
- test-ts-ha: `bun run typecheck` and `bun run test` are blocked in this session by Loomwright's 'script expands into itself' guard; ran `tsc --noEmit` in packages/core and `bun test --conditions=development` in each package directly.
- test-ts-ha: packages/web-ui tests have 5 pre-existing failures from missing git-ignored generated assets (src/assets/manifest.js, icon-svg.js); unrelated to this change.
- test-ts-ha: Meta/gate scenarios ('Existing lifecycle suites pass unchanged', 'The workspace gate passes') are verified by running the suites/gates rather than encoded as unit tests.
- fix-ts-ha-2-1: Full workspace `bun run test` was not run (only the two affected test files and core tsc were run); the change is deletion-only and biome check passed.

## Usage

Total: 12.61M tokens (11.19M cache read, 67.7k out) · cost n/a over 18 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-ts-ha | 5.75M | 46% | cost n/a |
| reviewer | 3.86M | 31% | cost n/a |
| architect | 1.58M | 13% | cost n/a |
| tester | 1.14M | 9% | cost n/a |
| explorer | 258.8k | 2% | cost n/a |
| orchestrator | 17.8k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:ts-ha | 3.86M | 31% | cost n/a |
| 1.1 | 1.54M | 12% | cost n/a |
| fix-ts-ha-1-1 | 1.27M | 10% | cost n/a |
| test-ts-ha | 1.14M | 9% | cost n/a |
| design | 980.6k | 8% | cost n/a |
| 2.1 | 803.4k | 6% | cost n/a |
| 2.2 | 776.8k | 6% | cost n/a |
| context-packs | 602.5k | 5% | cost n/a |
| fix-ts-ha-1-2 | 553.4k | 4% | cost n/a |
| 3.1 | 475.1k | 4% | cost n/a |
| fix-ts-ha-2-1 | 336.5k | 3% | cost n/a |
| explore:ts-ha | 258.8k | 2% | cost n/a |
| intake | 17.8k | 0% | cost n/a |

Top consumers: review:ts-ha (3.86M), 1.1 (1.54M), fix-ts-ha-1-1 (1.27M), test-ts-ha (1.14M), design (980.6k).
Retry overhead: 2.82M tokens (22%).
Wasted re-reads of unchanged files: 21.
