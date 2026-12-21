# split-homekit-on-start: done

The requester wants HomekitService.onStart() in packages/core/src/services/homekit-service.ts refactored so its roughly 110-line body becomes a short orchestration that calls named private helpers for lazy hap-nodejs loading, bridge preparation (storage path, catalog load, diagnostics, Bridge creation, disableUnusedIDPurge, publishTarget), catalog accessory-source startup, and arming the unref'd ready-fallback timer. The existing code is to move verbatim, preserving the exact execution order, the lazy import and early return on load failure, every log message/field assignment, and all existing behaviour; HomekitServiceOptions, routes, the accessory catalog and publication gates stay untouched, and the existing HomeKit tests plus the workspace typecheck, check:ci and test gates must pass unchanged.

## Branches (local only; nothing was pushed)

- ts-ha: `change/split-homekit-on-start` at fbb950fa57ac (5 commits)
- AI repo: `change/split-homekit-on-start` (archive commit fbb950fa57ac)

## Tasks

- [x] 1.1 (ts-ha, task): Extract the HomeKit startup helpers and slim `onStart()` — 1 failed attempt
- [x] fix-ts-ha-1-1 (ts-ha, review-fix): Fix review finding (packages/core/tests/homekit-service.test.ts:406): The spec adds five scenarios, but tests/homekit-service.test.ts has no test whose name mentions 'HAP load failure return
- [x] test-ts-ha (ts-ha, test): Ensure every scenario of ts-ha has a test
- [x] fix-ts-ha-2-1 (ts-ha, review-fix): Fix review finding (packages/core/tests/homekit-service.test.ts:444): The spec scenario also requires the crypto polyfill import before `hap-nodejs`, resetting flags/phase signals, and armin

## Spec

Archived as `openspec/changes/archive/2026-12-21-split-homekit-on-start`.

## Risks and things not checked

- intake: Not verified against a graph or source (intake only); scope is inferred solely from the request text.
- intake: The request lists packages/core/tests/device-catalog-source.test.ts, which may or may not exist at that path — worth confirming during design.
- design: OnStart line-count/structure is verified by review; existing HomeKit behavioural tests are the regression guard.
- design: Load-failure early return has no dedicated existing test; preserved verbatim to avoid changing scope or test files.
- context-packs: Line ranges are hints from the current file state; implementer should confirm before editing.
- context-packs: No existing test covers the hap-nodejs load-failure branch; the pack states existing behaviour must be preserved and tests are handled separately.
- 1.1: The hap-nodejs load-failure branch remains covered only by code review, not a runtime test.
- 1.1: Root `bun run typecheck`/`bun run test` scripts were blocked by the harness as self-expanding; ran per-package tsc, full core test suite, format:check, check:ci, and test:affected successfully.
- review:ts-ha: Shell/git commands were blocked in this session, so I reviewed the current change-branch files and surrounding code instead of running `git diff 007bddc..change/split-homekit-on-start`; tests and gates were not re-run.
- review:ts-ha: Proposal Impact still lists only packages/core/src/services/homekit-service.ts while the change also updates packages/core/tests/homekit-service.test.ts and homekit-service-load-failure.test.ts; tasks.md 1.1 remains unchecked.
- fix-ts-ha-1-1: The load-failure test spawns a Bun child process using process.execPath and --conditions=development, adding small test overhead and depending on the repo runtime.
- fix-ts-ha-1-1: Only the core package's tests were run; shared/web-ui/cli were untouched. Direct tsc --noEmit passed for @ts-ha/core; root script invocations were blocked by the tool guard, so equivalent direct commands were used.
- test-ts-ha: Running bun test directly from the worktree root does not execute package pretest hooks, so web-ui tests fail on missing generated assets; core tests (the affected package) all pass.
- test-ts-ha: The order test confirms the main observable ordering and no-publish behavior, but does not directly observe the crypto-polyfill import ordering.
- fix-ts-ha-2-1: Did not run the full workspace test suite; ran the two HomeKit test files plus core tsc and Biome/guards.

## Usage

Total: 22.29M tokens (21.18M cache read, 56.6k out) · cost n/a over 12 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-ts-ha | 17.90M | 80% | cost n/a |
| reviewer | 2.49M | 11% | cost n/a |
| architect | 949.9k | 4% | cost n/a |
| tester | 482.3k | 2% | cost n/a |
| explorer | 450.3k | 2% | cost n/a |
| orchestrator | 17.6k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| fix-ts-ha-1-1 | 14.79M | 66% | cost n/a |
| review:ts-ha | 2.49M | 11% | cost n/a |
| 1.1 | 2.01M | 9% | cost n/a |
| fix-ts-ha-2-1 | 1.11M | 5% | cost n/a |
| context-packs | 487.7k | 2% | cost n/a |
| test-ts-ha | 482.3k | 2% | cost n/a |
| design | 462.2k | 2% | cost n/a |
| explore:ts-ha | 450.3k | 2% | cost n/a |
| intake | 17.6k | 0% | cost n/a |

Top consumers: fix-ts-ha-1-1 (14.79M), review:ts-ha (2.49M), 1.1 (2.01M), fix-ts-ha-2-1 (1.11M), context-packs (487.7k).
Retry overhead: 1.43M tokens (6%).
Wasted re-reads of unchanged files: 17.
