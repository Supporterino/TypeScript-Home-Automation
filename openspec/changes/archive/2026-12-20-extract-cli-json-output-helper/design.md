## Context

`packages/cli/src/commands/` contains 34 copies of the same guard across nine files:
`rooms.ts` (8), `automations.ts` (7), `devices.ts` (6), `walls.ts` (5), `state.ts` (4),
and `config.ts`, `weather.ts`, `energy.ts`, `logs.ts` (1 each). Each one prints
`JSON.stringify(value, null, 2)` through `console.log` and returns, so the JSON output
shape is duplicated at every read command. `packages/cli/src/format.ts` already owns the
CLI's display helpers (`formatTable`, `formatValue`, `formatLogEntry`,
`weatherUnavailableMessage`), and every one of the nine files already imports from it.
`packages/cli/src/index.ts` parses `--json` once and passes it as the final `json`
argument to each handler, so no entry-point change is needed.

Three other `JSON.stringify` calls must not change: the config file write in
`packages/cli/src/config.ts:57`, the human-readable wall config in
`walls.ts::getWall()` line 41, and the compact `JSON.stringify(entry)` used by
`followLogs`'s `printEntry` (`logs.ts` around line 138). The last one is deliberately
one object per line for `jq`; the guard's pretty-printed shape is different.

## Decisions

### D1 — Add `outputJson` to the existing `format.ts`

```ts
export function outputJson(json: boolean, value: unknown): boolean {
  if (!json) return false;
  console.log(JSON.stringify(value, null, 2));
  return true;
}
```

The helper returns whether it printed, so each call site becomes the control-flow
equivalent `if (outputJson(json, value)) return;`. A `void` helper would need a second
`if (json) return;` line after it, which reintroduces the flag check at every site.
`format.ts` is the existing home for CLI display helpers, and every touched command
already imports from `../format.js`, so this adds no new module and no new import
statement. Rejected: a new `output.ts` module (a second formatting module for one
four-line function); a `{ json, value }` options object (more ceremony, no benefit);
placing it in `@ts-ha/shared` or `@ts-ha/core` (it is CLI output, and the dependency
rule says the CLI may depend on them, not the reverse).

### D2 — Preserve the bytes exactly

The helper calls `console.log(JSON.stringify(value, null, 2))` — the same expression as
the guard it replaces. `console.log` appends the single trailing newline, keys keep
`JSON.stringify` ordering, and there is no prefix. Rejected: `process.stdout.write(... +
"\n")` (hand-rolled newline, different backpressure semantics, and easy to get wrong);
a helper that takes an already-serialized string (the caller would keep the
`JSON.stringify` duplication).

An `undefined` value behaves exactly as before: `JSON.stringify(undefined, null, 2)` is
`undefined` and `console.log(undefined)` prints `undefined` plus a newline. Every
current call site passes a response object, so this is only a parity note.

### D3 — Replace only the guard blocks

Each `if (json) { console.log(JSON.stringify(<value>, null, 2)); return; }` becomes
`if (outputJson(json, <value>)) return;` with the same `<value>` expression. The
`devices.ts` guard nested inside `sendDeviceCommand`'s `try` keeps its position, and
`logs.ts::getLogs` keeps its early `follow` branch. The three non-guard serialization
sites in Context stay direct. The guard count after the change is zero; the helper is
the only pretty-printing path in `commands/`.

### D4 — No interface or entry-point change

Command exports and their `(client, ..., json)` signatures are untouched. Only the
`../format.js` import list gains `outputJson`, and `index.ts` is not edited. Exit codes
and `DebugClient` calls are unchanged; the `process.exit(1)` paths after a non-JSON
guard still run as before.

### D5 — Tests

New `packages/cli/tests/output-json.test.ts` follows `format.test.ts` and
`commands-read.test.ts`: mock `console.log` in `beforeEach`, restore it in `afterEach`,
then assert:

1. `outputJson(true, value)` calls `console.log` exactly once and returns `true`; the
   logged string equals `JSON.stringify(value, null, 2)` for a nested, multi-line value,
   proving two-space indentation and no prefix.
2. `outputJson(false, value)` makes no call and returns `false`.
3. A second `true` call after a `false` call prints only once, proving the flag is the
   only switch.

The existing command suites are the parity proof and are extended with scenario-named
tests, not left untouched:

- `commands-rooms.test.ts` gains "still emits the same JSON for a rooms listing with
  --json".
- `commands-walls.test.ts` gains the "walls json output" group: JSON parity for the walls
  list and a check that `getWall`'s human-readable config print stays direct.
- `commands-state.test.ts` gains five JSON-parity tests (list, get, missing get, set,
  delete) and a source check that the rooms and state modules hold no old guard or
  `JSON.stringify`.
- `devices-command.test.ts` gains "A command's JSON mode replaces human output" — the
  `listDevices(client, true)` test with a mocked `console.log` proving exactly one log
  call whose text parses to the catalog and carries no table header, separator rule, or
  summary line — and "A command with --json still emits the same JSON", alongside its
  existing `JSON.parse` assertion on `listDevices(client, true)` output.

`commands-read.test.ts` and `format.test.ts` stay unchanged and keep exercising
`json: false` and the human output. None of these byte-assert the old guard path, so the
helper suite supplies the exact-bytes assertion and the command suites supply the
semantic-parity assertion.

The same new file carries source-reading assertions that name the remaining scenarios:

4. `outputJson` adoption: scans the nine command modules for any old `if (json)` guard
   block and counts the `if (outputJson(json, ...)) return;` call sites against the
   expected 34. This check needs the command-guard tasks to have landed.
5. `outputJson` stays CLI-internal: scans `packages/shared/src`, `packages/core/src`, both
   barrels, and `scripts/contract-inventory.json` for `outputJson`, so an accidental
   contract export fails a test rather than only a review.
6. `packages/cli/src/index.ts` is unchanged: one `--json` parse branch, no `outputJson`
   mention, `json` passed as the final handler argument; the existing CLI suite covers
   flag parsing at runtime.
7. Non-guard serialization stays direct in `config.ts`, `getWall()`, and `printEntry`, and
   the Changeset scopes only `@ts-ha/cli`.

Items 4–7 reuse the file-reading style `format.test.ts` already uses; they assert
invariants, not runtime behaviour, and touch no command signature or output. The
`listDevices` JSON-mode scenario is asserted in `devices-command.test.ts`, not in
`output-json.test.ts`.

### D6 — Release

The change edits a published package (`@ts-ha/cli`), so add a patch Changeset listing
only `@ts-ha/cli`, per the root `AGENTS.md`. There is no documentation update:
`docs/cli.md` already promises raw JSON and `jq` piping, and the bytes do not change.

## Contract Changes

None. `outputJson` is `@ts-ha/cli`-internal. It is not a `@ts-ha/shared` contract, not in
`scripts/contract-inventory.json`, adds no dependency, and adds no dependency-direction
edge; the only edges remain the existing `cli` → {`core`, `shared`}.

## Risks / Trade-offs

- **Exact site count** → The nine files hold 34 guards. A missed site leaves a duplicate
  path; the final verification task searches `packages/cli/src/commands/` for the old
  block, and each replacement task runs the relevant command tests.
- **No existing byte-level command test** → Existing command tests assert parsed JSON or
  human output, not the exact pretty-printed string. The new helper test covers the exact
  bytes, and `devices-command.test.ts`'s "A command's JSON mode replaces human output"
  covers JSON-mode suppression of human output; the remaining command output parity rests
  on the existing tests (plus the added parity scenarios) and the mechanical
  one-expression replacement. This is the request's stated acceptance basis.
- **Task touch lists stay frozen** → This reword cannot edit `tasks.md` metadata, so the
  scenario-named test additions in `commands-rooms.test.ts`, `commands-walls.test.ts`,
  `commands-state.test.ts`, and `devices-command.test.ts` are not listed in the relevant
  command tasks' `touches` globs. Implementers should include those test files when
  changing the command modules.
- **Invariant scenarios are source checks** → "The helper is absent from shared and core"
  and "The CLI entry point needs no edit" are asserted by reading files, not by
  behavioural tests. They catch an accidental export or entry-point edit, but cannot
  prove runtime behaviour; `bun run check:ci` and `bun run test` remain the backstop.
- **Uneven command coverage** → `devices`, `rooms`, `walls`, `state`, `energy`, and
  `weather` have direct command tests; the `automations` list, `config`, and `logs` do not.
  Those sites are covered by the helper's exact-bytes test and `tsc`, not by a
  command-level assertion, which matches the request's verification list.
- **Nested guard in `devices.ts`** → The `sendDeviceCommand` guard sits inside a `try`.
  Replacing it in place keeps the `catch` behaviour for transport errors unchanged.
- **`logs --follow` shape** → The compact per-line JSON must stay direct; routing it
  through `outputJson` would pretty-print and break line-delimited `jq`. D3 and the spec
  keep it out of scope.
- **Changeset beyond the request's file list** → The request lists code and test files
  only; the patch Changeset is added because the repo requires one for a published
  package. It records the internal refactor and changes no published behaviour.

## Migration Plan

None. No data, config, API, or output migration; rollback is a code revert.

## Open Questions

None. The request fixes the helper signature, location, replacement shape, exemptions,
and acceptance criteria.
