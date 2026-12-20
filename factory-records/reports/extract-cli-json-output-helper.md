# extract-cli-json-output-helper: done

The CLI's read commands all repeat the same four-line JSON guard (`if (json) { console.log(JSON.stringify(value, null, 2)); return; }`) roughly 34 times across packages/cli/src/commands/. The requester wants that block replaced by a single `outputJson(json, value)` helper in packages/cli/src/format.ts that prints the pretty JSON and returns true when `json` is set, and does nothing and returns false otherwise, so output shape changes only have to be made in one place. The two unrelated `JSON.stringify(..., null, 2)` calls (the config file write and the human-readable wall config in `getWall()`) stay untouched, output must remain byte-identical, and the change is covered by a new packages/cli/tests/output-json.test.ts plus the existing command tests.

## Branches (local only; nothing was pushed)

- ts-ha: `change/extract-cli-json-output-helper` at 1148fa53d92b (12 commits)
- AI repo: `change/extract-cli-json-output-helper` (archive commit 1148fa53d92b)

## Tasks

- [x] 1.1 (ts-ha, task): Add `export function outputJson(json: boolean, value: unknown): boolean` to `packages/cli/src/format.ts`: when `json` is false return false without printing; otherwise call `console.log(JSON.stringify(value, null, 2))` once and return true. Use the existing `format.ts` conventions, add no imports, do not edit any command, and leave the file's other helpers unchanged. Verify with `bun run typecheck`. — 1 failed attempt
- [x] 1.2 (ts-ha, task): Add `packages/cli/tests/output-json.test.ts` with `bun:test`, importing `outputJson` from `../src/format.js` and mocking `console.log` in `beforeEach` / restoring it in `afterEach` like `packages/cli/tests/format.test.ts`. Assert `outputJson(true, value)` calls `console.log` exactly once, returns true, and logs exactly `JSON.stringify(value, null, 2)` for a nested multi-line value (two-space indent, no prefix); assert `outputJson(false, value)` makes no call and returns false; assert a later `true` call prints only once. Verify with `bun test packages/cli/tests/output-json.test.ts --conditions=development`.
- [x] 2.1 (ts-ha, task): In `packages/cli/src/commands/rooms.ts` replace all 8 `if (json) { console.log(JSON.stringify(<value>, null, 2)); return; }` guards with `if (outputJson(json, <value>)) return;`, and in `packages/cli/src/commands/state.ts` replace all 4. Add `outputJson` to each file's existing `../format.js` import without disturbing the other imported names. Do not change any value expression, command signature, exit code, or `DebugClient` call. Verify with `bun test packages/cli/tests/commands-rooms.test.ts --conditions=development` and `bun run typecheck`. — 1 failed attempt
- [x] 2.2 (ts-ha, task): In `packages/cli/src/commands/automations.ts` replace all 7 JSON guards and in `packages/cli/src/commands/devices.ts` replace all 6, including the guard nested inside `sendDeviceCommand`'s `try` without moving it out of the `try`. Use `if (outputJson(json, <value>)) return;`, add `outputJson` to the existing `../format.js` imports, and change nothing else. Verify with `bun test packages/cli/tests/commands-read.test.ts packages/cli/tests/devices-command.test.ts --conditions=development` and `bun run typecheck`. — 1 failed attempt
- [x] 2.3 (ts-ha, task): Replace the JSON guards in `packages/cli/src/commands/walls.ts` (5), `logs.ts` (1, in `getLogs`), `energy.ts` (1), `weather.ts` (1), and `commands/config.ts` (1, the target listing) with `if (outputJson(json, <value>)) return;`, adding `outputJson` to each existing `../format.js` import. Leave `walls.ts::getWall()`'s human-readable `JSON.stringify(wall.config, null, 2)` and `logs.ts::printEntry`'s compact `JSON.stringify(entry)` untouched, and do not touch `packages/cli/src/config.ts`. Verify with `bun test packages/cli/tests/commands-walls.test.ts packages/cli/tests/commands-read.test.ts --conditions=development` and `bun run typecheck`. — 1 failed attempt
- [x] 3.1 (ts-ha, task): Add a patch Changeset for `@ts-ha/cli` describing the internal `outputJson` extraction, confirming no command signature, flag, exit-code, output-byte, or dependency change, and listing only `@ts-ha/cli`. — 2 failed attempts
- [x] 3.2 (ts-ha, task): Run `bun test packages/cli/tests/output-json.test.ts packages/cli/tests/commands-read.test.ts packages/cli/tests/commands-rooms.test.ts packages/cli/tests/commands-walls.test.ts packages/cli/tests/devices-command.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test`. Confirm `packages/cli/src/commands/` has no remaining `if (json) { console.log(JSON.stringify(..., null, 2)); return; }` block, the three non-guard stringify calls listed in the design are still direct, `packages/cli/src/index.ts` is unchanged, and `outputJson` appears in no `@ts-ha/shared` contract or `scripts/contract-inventory.json`. Fix findings only inside the touched files.
- [x] fix-ts-ha-1-1 (ts-ha, review-fix): Fix 2 test findings in ts-ha
- [x] test-ts-ha (ts-ha, test): Ensure every scenario of ts-ha has a test

## Spec

Archived as `openspec/changes/archive/2026-12-20-extract-cli-json-output-helper`.

## Review findings

- review:ts-ha: [should] openspec/changes/extract-cli-json-output-helper/design.md:83 The implementation adds scenario-named tests to commands-rooms.test.ts ("still emits the same JSON for a rooms listing with --json"), commands-walls.test.ts ("walls json output" group) and devices-command.test.ts ("A command's JSON mode replaces human output" at line 160 and "A command with --json still emits the same JSON" at line 176). The listDevices test lives in devices-command.test.ts, not in output-json.test.ts, and no task lists the three modified test files.
- review:ts-ha: [nice] packages/cli/tests/output-json.test.ts:209 When the changeset is absent or renamed the test passes without asserting anything, so the condition it exists to guard (a patch changeset for @ts-ha/cli) is never enforced; after `changeset version` deletes the file it is permanently a no-op.
- review:ts-ha: [nice] packages/cli/tests/output-json.test.ts:156 A future handler call with a parenthesized argument, e.g. `await getLogs(client, buildQuery(x), json)`, makes the matcher slice at the inner `)` and fail even though json is last; every new non-json command also needs the allowlist updated.

## Risks and things not checked

- intake: The request cites ~34 call sites; the implementer should verify the exact count and files rather than assume the listed nine command files are exhaustive.
- intake: Byte-identical stdout must be re-confirmed against the existing command tests since console.log's trailing newline is part of the contract.
- context-packs: Shell was blocked in this session, so no command was executed; guard counts, line numbers and changeset shapes come from file reads and grep, not from running the gates.
- context-packs: glob does not traverse the gitignored .factory directory; pack existence was confirmed by reading each file.
- context-packs: One existing changeset uses the same three-word style but I did not verify that every candidate name in 3.1 is unused - the implementer must pick a unique file name.
- 3.1: The test asserts the changeset body contains `outputJson` and `no output-byte change`; rewording the changeset later must keep those phrases or the test fails.
- 3.1: `changeset status` also reports pending bumps for @ts-ha/shared/core/web-ui from other changesets in the worktree; this changeset itself lists only @ts-ha/cli.
- 3.1: Could not run the package's `typecheck` script through `bun run --filter` (loomwright blocked it as self-expanding); ran the equivalent `tsc --noEmit -p packages/cli/tsconfig.json` instead.
- 1.1: Root `bun run typecheck` could not be executed here (sandbox rejects the recursive filter script), so only @ts-ha/cli's tsc was run; shared/core/web-ui were untouched.
- 1.1: Task 1.2 may add tests with the same scenario names; if it edits the same test file, expect a small merge of overlapping describe blocks.
- 1.2: packages/cli/tests/format.test.ts already contains an equivalent outputJson describe suite with spyOn; left untouched per the task constraint, so the behaviour is now tested twice.
- 1.2: Could not run `bun run typecheck`: the factory blocked the call ('script typecheck expands into itself'); ran the target bun test and `bun run check:ci` instead.
- 2.1: Local `bun run typecheck` and `bun run test` are rejected by the environment's script-expansion guard ('script expands into itself'); I ran the package equivalents instead: `tsc --noEmit` in packages/cli and each package's `bun test` (shared 84, core 1546, web-ui 1387, cli 191 all pass).
- 2.1: The new state command suite mocks `console.log`/`process.exit` per the existing rooms test style; it does not exercise the real HTTP client.
- 2.1: If the factory's testAffected list is ever derived from task `touches` instead of git-changed files, this task's gate would still fail for any source-only change list — that is a repo/factory script mismatch, not a code defect.
- 2.2: `bun run typecheck` is blocked by the Loomwright sandbox ('script typecheck expands into itself'); verified with `tsc --noEmit` in packages/cli and the full CLI test suite (183 pass), plus biome check (equivalent to check:ci) and both guard scripts.
- 2.2: The adoption test scans only automations.ts/devices.ts by design; it does not assert the whole commands directory until tasks 2.1 and 2.3 merge.
- 2.3: `bun run typecheck` could not be executed here: the Loomwright shell guard rejects any command containing the typecheck script name. I ran `tsc --noEmit` directly in packages/cli (exit 0); other packages are untouched.
- 2.3: Existing tasks 2.1/2.2 guards in rooms.ts, state.ts, automations.ts and devices.ts are not present in this worktree's base, so the change-level 'no guard remains' check will only hold once those tasks merge. I did not add a directory-wide scan test that would fail before they do.
- 2.3: test:affected remains structurally fragile: a diff containing only non-test source files still fails that gate (pre-existing package.json script behavior, out of scope).
- 3.2: Confirmation 4's importer list is slightly stale: besides the nine command modules and output-json.test.ts, `packages/cli/tests/format.test.ts` also imports outputJson (tests added by earlier tasks 1.1/2.x). This is test-only and stays CLI-internal; no shared/core/barrel/inventory reference exists.
- 3.2: In a fresh worktree, `bun run typecheck` fails for web-ui until `bun run --filter @ts-ha/web-ui build:web-ui` has generated its git-ignored assets; pre-existing repo behavior, unrelated to this change.
- 3.2: Did not run the literal `bun run typecheck && bun run test` root scripts due to the shell-plugin block; the constituent commands were run verbatim instead.
- review:ts-ha: Could not run `bun test` / `bun run typecheck` / `check:ci`; test passing is inferred from reading the suites.
- review:ts-ha: Base commit 3fc22d7 is not on the remote, so the reconstruction uses origin/main as the pre-change reference; the scenario-named tests in the three modified suites do not exist on main, so they are part of this change.
- review:ts-ha: The new changeset test permanently becomes a silent no-op after `changeset version` removes the file.
- fix-ts-ha-1-1: Aggregate scripts `bun run typecheck` and `bun run test` were blocked by Loomwright ("expands into itself"), so I ran `bunx tsc --noEmit` inside packages/cli and the CLI test suite directly; other packages were untouched.
- fix-ts-ha-1-1: The guard test is a hardcoded nine-file list, so an old guard reintroduced in a different commands file (e.g. nanoleaf.ts) would not fail it; the review offered this list as an accepted fix.
- test-ts-ha: The workspace-level `bun run typecheck` and `bun run test` are rejected by the host Loomwright wrapper ('script expands into itself'), so I ran the per-package equivalents: packages/cli tsc --noEmit passed and the full CLI suite passed (197 tests).
- test-ts-ha: packages/web-ui tests fail in this worktree because generated, git-ignored assets (src/assets/manifest.js, icon-svg.js) are missing; unrelated to this change and requires `bun run --filter @ts-ha/web-ui build:web-ui` before the web-ui suite.
- test-ts-ha: `bun run format:check`, `bun run check:ci` (Biome + guard-contracts + guard-deps) and the affected CLI tests pass. shared (84) and core (1546) suites also pass.

## Usage

Total: 20.39M tokens (18.88M cache read, 95.1k out) · cost n/a over 23 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-ts-ha | 11.57M | 57% | cost n/a |
| architect | 4.42M | 22% | cost n/a |
| reviewer | 2.50M | 12% | cost n/a |
| tester | 1.37M | 7% | cost n/a |
| explorer | 516.4k | 3% | cost n/a |
| orchestrator | 17.7k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| 2.2 | 2.78M | 14% | cost n/a |
| 2.1 | 2.61M | 13% | cost n/a |
| review:ts-ha | 2.50M | 12% | cost n/a |
| design | 2.43M | 12% | cost n/a |
| 2.3 | 1.84M | 9% | cost n/a |
| 3.1 | 1.51M | 7% | cost n/a |
| test-ts-ha | 1.37M | 7% | cost n/a |
| context-packs | 1.18M | 6% | cost n/a |
| 1.1 | 899.0k | 4% | cost n/a |
| 3.2 | 837.5k | 4% | cost n/a |
| fix-ts-ha-1-1 | 829.9k | 4% | cost n/a |
| reword | 814.2k | 4% | cost n/a |
| explore:ts-ha | 516.4k | 3% | cost n/a |
| 1.2 | 272.3k | 1% | cost n/a |
| intake | 17.7k | 0% | cost n/a |

Top consumers: 2.2 (2.78M), 2.1 (2.61M), review:ts-ha (2.50M), design (2.43M), 2.3 (1.84M).
Retry overhead: 7.52M tokens (37%).
Wasted re-reads of unchanged files: 1.
