# cli-json-output Specification

## Purpose

TBD - created by archiving change extract-cli-json-output-helper. Update Purpose after archive.

## Requirements

### Requirement: Single JSON Output Helper

`@ts-ha/cli` MUST provide `outputJson(json: boolean, value: unknown): boolean` in
`packages/cli/src/format.ts`. When `json` is true the helper MUST print
`JSON.stringify(value, null, 2)` using `console.log` and return `true`. When `json` is
false the helper MUST print nothing and return `false`.

#### Scenario: The helper prints pretty JSON and reports that it printed

- **WHEN** `outputJson(true, { count: 2, devices: [{ id: "lamp", reachable: true }] })`
  is called with a mocked `console.log`
- **THEN** `console.log` is called exactly once with the two-space-indented JSON text
  and the helper returns `true`

#### Scenario: The helper prints nothing when JSON output is off

- **WHEN** `outputJson(false, { count: 2 })` is called with a mocked `console.log`
- **THEN** `console.log` is not called and the helper returns `false`

### Requirement: Byte-Identical JSON Output

The helper MUST produce exactly the bytes of the block it replaces:
`console.log(JSON.stringify(value, null, 2))`. That is two-space indentation, no prefix,
and the single trailing newline that `console.log` adds. It MUST NOT use
`process.stdout.write`, add a label, re-order keys, or otherwise change the serialized
text.

#### Scenario: Nested output keeps two-space indentation and one trailing newline

- **WHEN** `outputJson(true, { a: 1, b: [true, null] })` is called with a mocked
  `console.log`
- **THEN** the single logged string is `{\n  "a": 1,\n  "b": [\n    true,\n    null\n  ]\n}`,
  so the process writes that text followed by exactly one newline

#### Scenario: A command's JSON mode replaces human output

- **WHEN** `listDevices(client, true)` from `packages/cli/src/commands/devices.ts` runs
  against a catalog response with `console.log` mocked
- **THEN** `console.log` is called exactly once, with text that parses to the catalog
  object and carries no table header, separator rule, or summary line, because
  `outputJson` returned `true` and the command returned before any human output

### Requirement: All Command JSON Guards Use The Helper

Every four-line JSON guard in `packages/cli/src/commands/` MUST become
`if (outputJson(json, value)) return;`. The nine touched files are `rooms.ts` (8
guards), `automations.ts` (7), `devices.ts` (6), `walls.ts` (5), `state.ts` (4), and
`config.ts`, `weather.ts`, `energy.ts`, `logs.ts` (1 each), for 34 guards total. No
`if (json) { console.log(JSON.stringify(..., null, 2)); return; }` block may remain in
that directory.

#### Scenario: No old JSON guard remains in the command modules

- **WHEN** `packages/cli/src/commands/` is searched for an `if (json)` block that calls
  `console.log(JSON.stringify(..., null, 2))` and returns
- **THEN** no match remains, and each of the 34 former sites calls
  `outputJson(json, <value expression>)` and returns when it is true

#### Scenario: A command with --json still emits the same JSON

- **WHEN** an existing command such as `ts-ha devices` is called with `json: true` and a
  catalog response
- **THEN** the emitted text parses to the same catalog object as before the refactor,
  as the `devices-command.test.ts` assertions cover

### Requirement: Helper Stays CLI-Internal

The helper MUST remain inside `@ts-ha/cli`, exported only from
`packages/cli/src/format.ts` for the command modules and tests. It MUST NOT be added to
`@ts-ha/shared`, `@ts-ha/core`, any package barrel, or
`scripts/contract-inventory.json`, and it MUST NOT add a dependency-direction edge or a
new dependency.

#### Scenario: The helper is absent from shared and core

- **WHEN** a source-reading test in `packages/cli/tests/output-json.test.ts` scans
  `packages/shared/src`, `packages/core/src`, both package barrels, and
  `scripts/contract-inventory.json`
- **THEN** no file there declares or re-exports `outputJson`, the inventory has no entry
  for it, and `guard-contracts` and `guard-deps` still pass

### Requirement: Command Interface Unchanged

Command exports, their `(client, ..., json)` parameters, the `json` flag parsing in
`packages/cli/src/index.ts`, exit codes, and `DebugClient` calls MUST NOT change.
Per-command edits are limited to the JSON-guard replacement and adding `outputJson` to
the existing `../format.js` import.

#### Scenario: The CLI entry point needs no edit

- **WHEN** a source-reading test reads `packages/cli/src/index.ts` and the existing CLI
  test suite runs after the change
- **THEN** the file still has its single `--json` parse branch, mentions `outputJson`
  nowhere, and passes `json` as the final argument to every command handler, and the CLI
  test suite passes

### Requirement: Non-Guard Serialization Unchanged

The helper MUST NOT absorb the config file write, the human-readable wall config printed
by `getWall()`, or the compact per-line log JSON used by `followLogs`. Those calls MUST
stay direct and keep their output shapes.

#### Scenario: Non-guard serialization stays direct

- **WHEN** `packages/cli/src/config.ts`, `packages/cli/src/commands/walls.ts`, and
  `packages/cli/src/commands/logs.ts` are inspected after the change
- **THEN** the config file write, `getWall()`'s human-readable config print, and
  `printEntry`'s compact log line still call `JSON.stringify` directly rather than
  `outputJson`, and each keeps its existing output shape
