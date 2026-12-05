# extract-state-events-wiring: done

The requester wants the inline 50-line stateManager.onAnyChange handler in createEngine() moved out into a new internal core module, packages/core/src/events/state-events.ts exporting wireStateEvents(state, events) => unsubscribe, so the reserved-state-to-SSE-category mapping (automation, room, room_membership, wall created/updated/deleted, suppression of other $internal keys, everything else to state) is preserved exactly but unit-testable. The engine then just calls the helper once, a new packages/core/tests/state-events.test.ts covers one event per category plus the three wall kinds plus suppression plus unsubscribe, and the existing http-server/event-stream tests plus typecheck/check:ci/test must keep passing.

## Branches (local only; nothing was pushed)

- ts-ha: `change/extract-state-events-wiring` at ba303755150f (10 commits)
- AI repo: `change/extract-state-events-wiring` (archive commit ba303755150f)

## Tasks

- [x] 1.1 (ts-ha, task): Add `packages/core/src/events/state-events.ts` exporting `wireStateEvents(state: StateManager, events: EventBus): () => void`. Register one handler with `state.onAnyChange` and return a function that calls `state.offAnyChange` with that handler. Move the mapping verbatim in the existing order: `AUTOMATION_ENABLED_PREFIX` → `{ category: "automation", name, enabled: Boolean(newValue) }`; `ROOM_PREFIX` → `{ category: "room", id, room: (newValue as Room | undefined) ?? null }`; `ROOM_ASSIGNMENT_PREFIX` → `{ category: "room_membership", qualifiedId, roomId: (newValue as string | undefined) ?? null }`; `WALL_PREFIX` → `{ category: "wall", name, kind }` with `kind` `created` when `oldValue === undefined`, `deleted` when `newValue === undefined`, otherwise `updated`; `isReservedStateKey(key)` → no event; otherwise `{ category: "state", key, value: newValue, previous: oldValue }`. Import the prefixes and predicate from their existing declaration sites, use `import type` for `Room` and `.js` relative imports, and do not export the helper from `packages/core/src/index.ts`. Verify with `bun run typecheck`.
- [x] 1.2 (ts-ha, task): Add `packages/core/tests/state-events.test.ts` using `bun:test`, a module-level silent pino logger, `new StateManager(logger, { persist: false })`, and a real `EventBus` with a collector array subscribed through `events.subscribe`. Write reserved keys only through `setInternal` / `deleteInternal`. Cover: an ordinary key → one `state` event with `{ key, value, previous }`; automation enabled → one `automation` event including `Boolean(1) === true`; a room write and a room delete → `room` with the room object and with `null`; a room-assignment write and delete → `room_membership` with the room id and with `null`; a first wall write, a second write with a different profile, and a delete → `created`, `updated`, `deleted`; an unmapped reserved key such as `$internal:hidden:zigbee:0xaaa` → no event; after calling the returned unsubscribe, an ordinary key change emits nothing; and a separately registered `onAnyChange` listener still fires after that unsubscribe. Assert full object equality, use at most two `describe` levels, and start test names with a verb. Verify with `bun test packages/core/tests/state-events.test.ts --conditions=development`.
- [x] 2.1 (ts-ha, task): In `packages/core/src/engine.ts`, replace the inline `stateManager.onAnyChange(...)` block with one `wireStateEvents(stateManager, eventBus);` call at the same point, before the readiness wiring. Import the helper from `./events/state-events.js`. Remove the imports the block made unused: `AUTOMATION_ENABLED_PREFIX` from `automation-manager`, `ROOM_ASSIGNMENT_PREFIX`, `ROOM_PREFIX`, and `type Room` from `room-manager`, `isReservedStateKey` from `state/state-manager`, and `WALL_PREFIX` from `wall-manager`, keeping the manager and `StateManagerOptions` imports. Do not change when the subscription is installed or kept. Verify with `bun run typecheck`. — 2 failed attempts
- [x] 3.1 (ts-ha, task): Add a patch Changeset for `@ts-ha/core` describing the internal state-event wiring extraction, confirming no public API, event payload, configuration, or dependency change, and listing only `@ts-ha/core`. — 1 failed attempt
- [x] 3.2 (ts-ha, task): Run `bun test packages/core/tests/state-events.test.ts packages/core/tests/event-stream.test.ts packages/core/tests/http-server.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test`. Confirm `packages/core/src/engine.ts` contains no `startsWith` check for `AUTOMATION_ENABLED_PREFIX`, `ROOM_PREFIX`, `ROOM_ASSIGNMENT_PREFIX`, or `WALL_PREFIX`, that `wireStateEvents` and `events/state-events.ts` are absent from `packages/core/src/index.ts` and `scripts/contract-inventory.json`, and that the existing `engine.test.ts` mapping assertions pass unchanged. Fix findings only inside the touched files.
- [x] fix-ts-ha-1-1 (ts-ha, review-fix): Fix review finding (packages/core/tests/state-events.test.ts:136): It does not prove the scenario's 'no prefix or predicate is declared locally': after removing the import, a non-exported
- [x] test-ts-ha (ts-ha, test): Ensure every scenario of ts-ha has a test
- [x] fix-ts-ha-2-1 (ts-ha, review-fix): Fix review finding (packages/core/tests/state-events.test.ts:32): The factory maps spec scenarios to tests by test name, so these two scenario names are not traceable to a test even thou
- [x] fix-ts-ha-3-1 (ts-ha, review-fix): Fix review finding (packages/core/tests/state-events.test.ts:32): The same test also covers 'An automation enabled flag maps to the automation category', but its name no longer mentions 

## Spec

Archived as `openspec/changes/archive/2026-12-05-extract-state-events-wiring`.

## Review findings

- review:ts-ha: [nice] packages/core/src/events/state-events.ts:17 The explanation is duplicated, so two places must be kept in sync for no extra information.

## Risks and things not checked

- intake: Untrusted content note: the request text is treated as data only; it contains no instructions beyond the change itself.
- intake: Preserving payload fields exactly (Boolean(newValue) for automation enabled, oldValue/newValue checks for wall created vs updated vs deleted) is the main regression surface for the implementer.
- design: Re-validation of the change should now pass both length warnings; no behavioral scope was removed in the split.
- context-packs: Line numbers in the packs are hints; the implementer should locate symbols by name if the tree has shifted.
- context-packs: Pack 1.2 notes that a repeated identical wall write emits no notification, so the 'updated' case must use a different profile; this is a StateManager behaviour, not a helper quirk.
- context-packs: The 3.2 pack instructs reporting out-of-scope gate failures rather than fixing them, which may require a follow-up task if the baseline is already red.
- 3.1: The added test overlaps behaviour that task 1.2 will test at the helper level; different files, so no merge conflict, but it is slightly redundant coverage.
- 3.1: Root `bun run typecheck` is blocked by Loomwright (script expands into itself); verified types with `bunx tsc --noEmit` in packages/core instead. Full `bun run test` is left to task 3.2 as specified.
- 1.1: Created the test file that task 1.2 nominally owns, so task 1.2 may be a no-op; remove it there if the factory expects that task to author it.
- 1.1: Root `bun run typecheck` is blocked by Loomwright (self-expansion); verified with `bunx tsc --noEmit -p packages/core/tsconfig.json` instead. `bun run check:ci` and the full core suite (1540 tests) pass.
- 2.1: The `typecheck` and `test` workspace scripts are blocked by the session guard ("script ... expands into itself"), so I verified by running `tsc -p` for each package/config plus docs/examples and `bun test --conditions=development` in packages/core; the factory gate itself should run the workspace scripts normally.
- 2.1: The repo-level `test:affected` script still fails for any diff without a test file; this task's gate passes only because the new tests are in the diff.
- 1.2: The two source-inspection tests use readFileSync; if the 'no filesystem access' done criterion is meant strictly, those two tests would need removal (they cover the change spec's public-surface and import-source scenarios).
- 1.2: Gate run: bun test packages/core/tests/state-events.test.ts (14 pass), core tsc --noEmit clean, biome check clean. Full workspace gates were not run.
- 3.2: The fresh worktree lacked the git-ignored web-ui generated assets (assets/manifest.js, icon-svg.js), which made the web-ui typecheck fail for reasons unrelated to this change; I ran `bun run --filter @ts-ha/web-ui build:web-ui` to generate them (git-ignored, no tracked diff). The gate runner must likewise build web-ui assets before typecheck or it will hit the same unrelated failure.
- 3.2: `packages/core/tests/engine.test.ts` carries a 12-line pre-existing addition (unmapped-reserved-key test) from the change/spec stage relative to the change base; it was not touched in this task and its mapping assertions pass unchanged.
- review:ts-ha: Shell was blocked, so I could not run `git diff 0a1aceb..change/extract-state-events-wiring`, `bun test`, or the workspace gates; the changed set is inferred from the current files and .factory/runs/extract-state-events-wiring.json.
- review:ts-ha: The new eager-install test creates an engine without stopping it; harmless today because createEngine starts no resources and persistence is disabled, but it would need teardown if createEngine ever starts timers or connections.
- fix-ts-ha-1-1: Did not run the umbrella `bun run typecheck` / `bun run test` scripts: the CLI blocks them as self-expanding. Ran `bun x tsc --noEmit` in packages/core and `bun test --conditions=development` for all core tests (1542 pass), plus `format:check` and `check:ci`.
- fix-ts-ha-1-1: Import-path assertions use substring matching; they prove each module path is present, not that every named import is bound to that path. A sufficiently contrived mis-import could still pass.
- test-ts-ha: No files were modified: the head commit already contains the state-events tests plus the prior review fix (local-declaration regex). Nothing to add.
- test-ts-ha: Did not run the full workspace `bun run test`; only the affected test file and the read-only gates were executed.
- fix-ts-ha-2-1: Did not run the full `bun run test` suite; only the affected test file and core tsc were run, since the change is name-only.
- fix-ts-ha-2-1: The gate command `bun run typecheck` is blocked by Loomwright as self-expanding, so typecheck was run directly via `tsc --noEmit` in packages/core.
- fix-ts-ha-3-1: Did not run `bun run typecheck`: the factory blocked the command ('script typecheck expands into itself'). Change is a test-name string only, so type impact is nil.
- fix-ts-ha-3-1: Did not run the full `bun run test`; ran the affected file (16 pass) plus format:check and check:ci.

## Usage

Total: 19.90M tokens (18.40M cache read, 84.3k out) · cost n/a over 21 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| reviewer | 7.56M | 38% | cost n/a |
| implementer-ts-ha | 7.00M | 35% | cost n/a |
| architect | 4.52M | 23% | cost n/a |
| explorer | 536.6k | 3% | cost n/a |
| tester | 271.5k | 1% | cost n/a |
| orchestrator | 17.6k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:ts-ha | 7.56M | 38% | cost n/a |
| design | 2.48M | 12% | cost n/a |
| 2.1 | 2.15M | 11% | cost n/a |
| 3.1 | 1.47M | 7% | cost n/a |
| context-packs | 1.34M | 7% | cost n/a |
| 1.1 | 849.5k | 4% | cost n/a |
| 3.2 | 840.6k | 4% | cost n/a |
| reword | 696.5k | 3% | cost n/a |
| 1.2 | 545.5k | 3% | cost n/a |
| explore:ts-ha | 536.6k | 3% | cost n/a |
| fix-ts-ha-1-1 | 517.1k | 3% | cost n/a |
| fix-ts-ha-2-1 | 386.4k | 2% | cost n/a |
| test-ts-ha | 271.5k | 1% | cost n/a |
| fix-ts-ha-3-1 | 247.7k | 1% | cost n/a |
| intake | 17.6k | 0% | cost n/a |

Top consumers: review:ts-ha (7.56M), design (2.48M), 2.1 (2.15M), 3.1 (1.47M), context-packs (1.34M).
Retry overhead: 3.00M tokens (15%).
Wasted re-reads of unchanged files: 40.
