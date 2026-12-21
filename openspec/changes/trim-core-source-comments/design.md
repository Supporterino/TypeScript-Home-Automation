## Context

`packages/core/src` holds 60 TypeScript files. Comments have grown beyond what the code
needs: multi-paragraph JSDoc essays (for example `HomekitServiceOptions` and
`state/state-manager.ts`), rationale duplicated between JSDoc and an inline comment
(`events/state-events.ts`), decorative section banners (155 matches across ~30 files),
and inline blocks that narrate a decision (the eleven-line block before the readiness
timer in `services/homekit-service.ts`). The code must stay readable, and the decisions
of record live in `docs/` and `openspec/`.

The change is comment-only: executable code, exports, types, tests, and formatting must
not change. Several tests read core source as text and assert substrings, exact
occurrence counts, or source order, so a careless comment reword can break a test even
though behaviour is unchanged.

## Goals / Non-Goals

**Goals**

- Remove comments that restate the code, duplicate a nearby JSDoc/comment, narrate
  history, or act as section banners across every TypeScript file under
  `packages/core/src`.
- Cap remaining JSDoc on exported symbols at one or two sentences, inline comments at a
  single `why` line, and exported-interface field descriptions at one line per field.
- Preserve security rules, ordering/durability invariants, MQTT/HomeKit identity
  constraints, consumer-facing markers, directives, and `biome-ignore` suppressions,
  compressed to at most two lines each.
- Keep every existing test green and the workspace gates passing with no code diff.

**Non-Goals**

- Behavioural refactors of `engine.ts`, `automation-manager.ts`, `http-server.ts`,
  `homekit-service.ts`, or `state-manager.ts`.
- Any code, export, type, test, formatting, config, docs, or `openspec/specs/` change.
- Any change in `packages/shared`, `packages/cli`, or `packages/web-ui`.
- Adding a new comment-hygiene test or lint rule (tests are explicitly out of scope).

## Decisions

### D1 — Apply the rules to all 60 core source files

Every `*.ts` file under `packages/core/src` is in scope, not just the eleven offenders
listed in the request, because the acceptance criteria apply to the whole tree.
`packages/core/src/chacha.d.ts` contains no comments and stays as-is. Tasks group files
into disjoint batches so they can run in parallel; one final verification task overlaps
all batches and runs after them.

Rejected: touching only the named offenders. It would leave banners and duplicated
JSDoc elsewhere and fail the whole-tree acceptance criteria.

### D2 — Deletion criteria and length caps

Delete a comment when it repeats the next line or the code, duplicates an enclosing
JSDoc or a neighbouring comment, narrates history ("previously", "now", "refactored"),
or belongs to a section-banner run. Remaining JSDoc on exported symbols is at most two
sentences; inline comments are one `why` line; exported-interface fields have one
description line each (required `@default`/`@deprecated` tag lines stay compact); no
consecutive comment block exceeds four lines.

Rejected: a flat two-line cap on every block. Some comments must carry both an
invariant and a marker (for example durability plus `@throws`), and four lines leaves
room while still removing the walls.

### D3 — What survives, and rewrite-vs-delete for guards

Keep, at most two lines each: security rules (never log secrets, PINs, or pairing
keys), ordering and durability invariants, MQTT/HomeKit identity constraints,
`@internal`/`@throws`/`@default`/`@deprecated`/`@param`, `/// <reference …>` lines, and
`biome-ignore` directives. Keep comments that explain why a non-obvious guard or
workaround exists, rewritten to one line: the Bun `chacha20-poly1305` polyfill, the
absolute `persistPath` for node-persist, event-stream drain/ordering, cached-json-client
insertion-order eviction, the energy aggregator's nested-features lookup, the
"Stamped by AggregateDeviceSource" notes, and the HomeKit catalog exception handling.

Rejected: moving those invariants into `docs/`. `docs/` is out of scope, and the
constraints need to sit beside the code they protect; a reader changing a guard sees
the rule only if it is local.

### D4 — Protect the source-inspecting tests

These tests read production files as strings and constrain their text:

- `http-server-structure.test.ts`: `buildApp()` block under 100 lines; exact match
  counts for `await this.readJsonBody(c)`, `c.req.json()`, `"Invalid JSON body"`, and
  `process.env.TZ ?? null`; the `biome-ignore` immediately above `isAuthorized`; exact
  export-line count; `index.ts` export line.
- `engine-wiring.test.ts`, `state-events.test.ts`: ordered `indexOf` markers and
  forbidden symbols in `engine-wiring.ts`, `engine.ts`, and `index.ts`, plus exact
  `wireStateEvents(...)` call count.
- Persistence and catalog suite guards: forbidden substrings in `device-registry.ts`,
  `state-manager.ts`, `device-state-store.ts`, and `homekit-accessory-catalog.ts`.
- `weather-services.test.ts`: forbidden cache members in the two weather services.

Rule for every task: never add code-like identifiers, call-like strings, or literal
values in comments of a guarded file, and remove banners rather than replacing them
with new comment lines inside `buildApp()`. Each batch task names the suites to run.

Rejected: changing the tests to loosen assertions. Tests are out of scope, and the
assertions are useful regression guards for these files.

### D5 — Verification without new tests

No test file is added or changed. Acceptance is proved by
`bun run typecheck && bun run check:ci && bun run test`, by the existing
source-inspecting suites (which automatically catch many comment regressions in the
riskiest files), and by a `git diff -- packages/core/src` review showing a comment-only
change. The spec's length and retention rules are review-checked by that diff and the
final verification task.

Rejected: adding a test that regex-scans comments for block length and banners. It
would change tests, which the request puts out of scope; a follow-up can add it if the
team wants automated drift protection.

### D6 — Patch Changeset for `@ts-ha/core`

Exported JSDoc is emitted into the package's `.d.ts` files, so trimming it changes the
published documentation even though behaviour is unchanged. Per the workspace rule that
published-package changes are recorded with a Changeset, add a patch Changeset for
`@ts-ha/core` only, stating the cleanup is comment-only.

Rejected: skipping the Changeset. The repo checklist asks for one on any published
package change; a patch note documents that no behaviour changed.

## Contract Changes

None. No `@ts-ha/shared` contract, `scripts/contract-inventory.json` entry, config/env
option, HTTP route, MQTT/HomeKit wire shape, or on-disk format changes. Dependency
direction is unchanged.

## Risks / Trade-offs

- **Accidentally touching code while trimming** → Keep every edit to comment lines;
  use `git diff -- packages/core/src` and comment-stripped comparison; gates prove types
  and behaviour are unchanged.
- **Losing an invariant or marker** → The security, ordering/durability, identity, and
  marker scenarios list what must survive; each batch task calls them out; tests cannot
  catch documentation loss, so the diff review must check them.
- **Rewording trips a source-inspecting test** → Guarded files carry forbidden-token
  lists in their tasks and the spec; batch tasks run the relevant suites, not only the
  full test pass at the end.
- **`buildApp` block grows or loses required tokens** → Only delete comments inside
  `buildApp`; never rewrap code or add call-like text; `http-server-structure.test.ts`
  enforces the 100-line limit, token counts, and the adjacent `biome-ignore`.
- **Deleting a subtle guard's reason** → Rewrite guard/workaround comments to one line
  and keep the listed workaround notes; do not delete when the reason is non-obvious.
- **Rules are review-enforced, not test-enforced** → The four-line cap, one-line field
  docs, and one-line inline comments have no automated check; the final verification
  task and diff review are the enforcement point, and a follow-up checker can lock it
  in later.
- **Assumption on Changeset scope** → The request does not mention a Changeset, but the
  repo's published-package rule applies; the only added file outside
  `packages/core/src` is `.changeset/*.md`, noted in the spec's out-of-scope scenario.

## Open Questions

None. The request fixes the scope, retention rules, constraints, and acceptance
criteria; the narrow reading (all core `.ts` files, no test edits, patch Changeset) is
recorded above.
