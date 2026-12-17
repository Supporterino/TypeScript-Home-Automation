## Why

Every CLI read command repeats the same four-line block:
`if (json) { console.log(JSON.stringify(value, null, 2)); return; }`. It appears 34
times across nine files in `packages/cli/src/commands/`, so changing the JSON output
shape, adding a flag, or fixing a formatting detail means editing every command. One
helper removes roughly 100 duplicated lines and gives the CLI a single JSON output path
without changing a single byte of what it prints.

## What Changes

- Add `outputJson(json: boolean, value: unknown): boolean` to
  `packages/cli/src/format.ts`. When `json` is true it prints
  `JSON.stringify(value, null, 2)` with `console.log` and returns true; otherwise it
  prints nothing and returns false.
- Replace the four-line JSON guard in `packages/cli/src/commands/rooms.ts`,
  `state.ts`, `walls.ts`, `automations.ts`, `devices.ts`, `logs.ts`, `energy.ts`,
  `weather.ts`, and `config.ts` with `if (outputJson(json, value)) return;` — 34 call
  sites in total (rooms 8, automations 7, devices 6, walls 5, state 4, config 1,
  weather 1, energy 1, logs 1).
- Add `packages/cli/tests/output-json.test.ts` asserting the exact printed bytes and the
  returned boolean for both flag values, that a command's `json: true` path prints once
  with no human output, and that `outputJson` stays CLI-internal with the entry point
  untouched.
- Leave the three non-guard `JSON.stringify` uses alone: the config file write in
  `packages/cli/src/config.ts`, the human-readable wall config in `getWall()`
  (`packages/cli/src/commands/walls.ts`), and the compact one-JSON-per-line output in
  `followLogs`'s `printEntry` (`packages/cli/src/commands/logs.ts`).
- Keep command signatures, `json` flags, exit codes, and `DebugClient` calls unchanged;
  `packages/cli/src/index.ts` needs no edit.
- Add a patch Changeset for `@ts-ha/cli`, as required for any published-package change.

## Capabilities

### New Capabilities

- `cli-json-output`: the CLI's single JSON output path — a helper that prints the
  pretty-printed value exactly once and reports whether it did, used by every command
  that supports `--json`.

### Modified Capabilities

None. The observable output of every command stays byte-identical, so no existing `cli`
requirement changes.

## Impact

- Repo: `ts-ha`.
- Code: `packages/cli/src/format.ts` gains `outputJson`; the nine command files above
  replace their JSON guards and add `outputJson` to their existing `../format.js`
  imports.
- Tests: new `packages/cli/tests/output-json.test.ts`; the existing
  `packages/cli/tests/commands-rooms.test.ts`, `commands-walls.test.ts`,
  `commands-state.test.ts`, and `devices-command.test.ts` gain scenario-named JSON-output
  tests (the `listDevices` JSON-mode test lives in `devices-command.test.ts`).
  `commands-read.test.ts` and `format.test.ts` stay unchanged and remain part of the
  command regression proof.
- Docs: none. `docs/cli.md` advertises `--json` and piping to `jq`; byte-identical
  output keeps it accurate.
- Release: patch Changeset for `@ts-ha/cli`.
- APIs/contracts/data: no `@ts-ha/shared` contract change, no
  `scripts/contract-inventory.json` entry, no dependency-direction edge, no new
  dependency, and no data migration. `outputJson` stays CLI-internal.
