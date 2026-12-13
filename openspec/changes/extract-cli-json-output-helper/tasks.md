## 1. Helper

- [ ] 1.1 Add `export function outputJson(json: boolean, value: unknown): boolean` to `packages/cli/src/format.ts`: when `json` is false return false without printing; otherwise call `console.log(JSON.stringify(value, null, 2))` once and return true. Use the existing `format.ts` conventions, add no imports, do not edit any command, and leave the file's other helpers unchanged. Verify with `bun run typecheck`.
  - repo: ts-ha
  - deps: none
  - touches: packages/cli/src/format.ts

- [ ] 1.2 Add `packages/cli/tests/output-json.test.ts` with `bun:test`, importing `outputJson` from `../src/format.js` and mocking `console.log` in `beforeEach` / restoring it in `afterEach` like `packages/cli/tests/format.test.ts`. Assert `outputJson(true, value)` calls `console.log` exactly once, returns true, and logs exactly `JSON.stringify(value, null, 2)` for a nested multi-line value (two-space indent, no prefix); assert `outputJson(false, value)` makes no call and returns false; assert a later `true` call prints only once. Verify with `bun test packages/cli/tests/output-json.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/cli/tests/output-json.test.ts

## 2. Command guards

- [ ] 2.1 In `packages/cli/src/commands/rooms.ts` replace all 8 `if (json) { console.log(JSON.stringify(<value>, null, 2)); return; }` guards with `if (outputJson(json, <value>)) return;`, and in `packages/cli/src/commands/state.ts` replace all 4. Add `outputJson` to each file's existing `../format.js` import without disturbing the other imported names. Do not change any value expression, command signature, exit code, or `DebugClient` call. Verify with `bun test packages/cli/tests/commands-rooms.test.ts --conditions=development` and `bun run typecheck`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/cli/src/commands/rooms.ts, packages/cli/src/commands/state.ts

- [ ] 2.2 In `packages/cli/src/commands/automations.ts` replace all 7 JSON guards and in `packages/cli/src/commands/devices.ts` replace all 6, including the guard nested inside `sendDeviceCommand`'s `try` without moving it out of the `try`. Use `if (outputJson(json, <value>)) return;`, add `outputJson` to the existing `../format.js` imports, and change nothing else. Verify with `bun test packages/cli/tests/commands-read.test.ts packages/cli/tests/devices-command.test.ts --conditions=development` and `bun run typecheck`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/cli/src/commands/automations.ts, packages/cli/src/commands/devices.ts

- [ ] 2.3 Replace the JSON guards in `packages/cli/src/commands/walls.ts` (5), `logs.ts` (1, in `getLogs`), `energy.ts` (1), `weather.ts` (1), and `commands/config.ts` (1, the target listing) with `if (outputJson(json, <value>)) return;`, adding `outputJson` to each existing `../format.js` import. Leave `walls.ts::getWall()`'s human-readable `JSON.stringify(wall.config, null, 2)` and `logs.ts::printEntry`'s compact `JSON.stringify(entry)` untouched, and do not touch `packages/cli/src/config.ts`. Verify with `bun test packages/cli/tests/commands-walls.test.ts packages/cli/tests/commands-read.test.ts --conditions=development` and `bun run typecheck`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/cli/src/commands/walls.ts, packages/cli/src/commands/logs.ts, packages/cli/src/commands/energy.ts, packages/cli/src/commands/weather.ts, packages/cli/src/commands/config.ts

## 3. Release and verification

- [ ] 3.1 Add a patch Changeset for `@ts-ha/cli` describing the internal `outputJson` extraction, confirming no command signature, flag, exit-code, output-byte, or dependency change, and listing only `@ts-ha/cli`.
  - repo: ts-ha
  - deps: none
  - touches: .changeset/*.md

- [ ] 3.2 Run `bun test packages/cli/tests/output-json.test.ts packages/cli/tests/commands-read.test.ts packages/cli/tests/commands-rooms.test.ts packages/cli/tests/commands-walls.test.ts packages/cli/tests/devices-command.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test`. Confirm `packages/cli/src/commands/` has no remaining `if (json) { console.log(JSON.stringify(..., null, 2)); return; }` block, the three non-guard stringify calls listed in the design are still direct, `packages/cli/src/index.ts` is unchanged, and `outputJson` appears in no `@ts-ha/shared` contract or `scripts/contract-inventory.json`. Fix findings only inside the touched files.
  - repo: ts-ha
  - deps: 1.2, 2.1, 2.2, 2.3, 3.1
  - touches: packages/cli/src/format.ts, packages/cli/src/commands/**, packages/cli/tests/output-json.test.ts, .changeset/*.md
