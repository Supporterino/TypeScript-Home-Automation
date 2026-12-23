# source-comments Specification

## Purpose

TBD - created by archiving change trim-core-source-comments. Update Purpose after archive.

## Requirements

### Requirement: Comment Cleanup Scope

Every TypeScript file under `packages/core/src` SHALL be reviewed against the comment
rules. Comments that restate the code or the next line, duplicate an enclosing JSDoc or
nearby comment, narrate history, or form a section-banner run SHALL be deleted.
Remaining JSDoc on exported symbols MUST be at most two sentences, inline comments MUST
be a single `why` line, and exported interface fields MUST have at most one description
line each.

#### Scenario: No comment block longer than four lines remains

- **WHEN** any file under `packages/core/src` is inspected
- **THEN** no consecutive comment block, JSDoc included, spans more than four lines,
  and no inline comment run spans more than one line

#### Scenario: Section banners are removed

- **WHEN** the source tree is searched for banner comments such as `// ── title ──`,
  `// ---- title ----`, or `// ==== title ====`
- **THEN** no such banner comment remains under `packages/core/src`

#### Scenario: Duplicate JSDoc and inline pair is removed

- **WHEN** `packages/core/src/events/state-events.ts` is inspected
- **THEN** the routing rule appears once, in the JSDoc on `wireStateEvents`, and the
  duplicate inline comment above the handler is gone

#### Scenario: Restating and history comments are removed

- **WHEN** a comment repeats the next statement or narrates a past change
- **THEN** the comment is removed unless it explains a non-obvious reason, in which
  case it is rewritten as one `why` line

#### Scenario: Exported JSDoc is compressed

- **WHEN** an exported symbol or exported interface in `packages/core/src` is inspected
- **THEN** its JSDoc is at most two sentences and each interface field has at most one
  description line, with any retained `@default` or `@deprecated` tag kept compact

### Requirement: Comment-Only Change

The change MUST NOT alter executable code, control flow, string literals, exports,
types, tests, or formatting other than comment removal or rewording. Removing comments
from each modified file MUST yield the same code tokens as before. Changed paths MUST
be limited to TypeScript files under `packages/core/src` and a Changeset under
`.changeset/`.

#### Scenario: Diff is comment-only

- **WHEN** the changed files are compared with comments ignored
- **THEN** code tokens, statements, exports, types, and string literals are identical
  to the pre-change files

#### Scenario: Out-of-scope files are untouched

- **WHEN** the final diff stat is inspected
- **THEN** no test, doc, config, `@ts-ha/shared`, `@ts-ha/cli`, or `@ts-ha/web-ui` file
  changed, and the only file outside `packages/core/src` is the new Changeset

#### Scenario: Formatting remains Biome-clean

- **WHEN** `bun run check:ci` runs
- **THEN** Biome reports no formatting or lint finding and both guard scripts pass,
  because code lines were not rewrapped or reformatted

### Requirement: Preserved Invariants and Markers

Security rules, ordering and durability invariants, MQTT/HomeKit identity constraints,
consumer-facing markers (`@internal`, `@throws`, `@default`, `@deprecated`, `@param`),
TypeScript directives, and `biome-ignore` suppressions MUST remain documented in at
most two lines each. Comments explaining a non-obvious guard or workaround MUST be
rewritten to one `why` line rather than deleted.

#### Scenario: Security rules survive

- **WHEN** `http/http-client.ts`, `http/http-server.ts`,
  `services/homekit-service.ts`, and `config.ts` are inspected
- **THEN** these remain documented in at most two lines each: sensitive query-parameter
  and token-segment masking for logs; health and webhook routes unauthenticated with API
  auth after them; `deliveryLogger` is the stdout-only logger; PINs and pairing keys are
  never logged; and MQTT credentials never appear in logs

#### Scenario: Ordering and durability invariants survive

- **WHEN** `state/state-manager.ts`, `state/json-persistence.ts`,
  `services/service-registry.ts`, `services/homekit-service.ts`,
  `device-sources/device-state-store.ts`, `engine-wiring.ts`, and `engine.ts` are
  inspected
- **THEN** these remain documented in at most two lines each: write-behind coalesced
  and serialized saves; reserved-namespace rejection with `@throws`; insertion-order
  service start and LIFO stop; flush-before-teardown; MQTT-before-device-sources
  construction; and engine shutdown ordering

#### Scenario: MQTT and HomeKit identity constraints survive

- **WHEN** `mqtt/mqtt-service.ts`, `services/homekit-descriptor-factory.ts`,
  `services/homekit-accessory-catalog.ts`,
  `services/homekit-sources/device-catalog-source.ts`, and
  `services/homekit-service.ts` are inspected
- **THEN** these remain documented in at most two lines each: z2m topic/prefix and
  reconnect/resubscribe rules; UUID seed derivation and `explicitUuid`; frozen catalog
  UUIDs and deterministic duplicate handling; additive-only catalog with stable UUIDs
  and hidden-device skip; and username/`persistPath` identity seeding

#### Scenario: Markers and directives survive

- **WHEN** the affected files are inspected
- **THEN** `@internal` on `http-server`, `log-buffer`, `cron-scheduler`,
  `execution-context`, `shelly-service`, and `homekit-service`; `@throws` on
  `state-manager`, `service-registry`, and `qualified-id`;
  `@default`/`@deprecated`/`@param` markers; `/// <reference types="bun" />`,
  `/// <reference path="../chacha.d.ts" />`; and the
  `biome-ignore lint/suspicious/noExplicitAny` directive in `buildApp` all remain

#### Scenario: Workaround comments are rewritten to one line

- **WHEN** `homekit-crypto-polyfill.ts`, `homekit-service.ts`,
  `http/event-stream.ts`, `http/cached-json-client.ts`, `energy/energy-aggregator.ts`,
  and the device-source files are inspected
- **THEN** the Bun chacha20-poly1305 polyfill, absolute `persistPath` for node-persist,
  event-stream drain/ordering, cached-json-client insertion-order eviction,
  nested-features lookup, and "Stamped by AggregateDeviceSource" notes each survive as
  a one-line `why` comment

### Requirement: Comment-Sensitive Source Tests Stay Green

Reworded or removed comments MUST keep every source-inspecting test passing. Comments
MUST NOT add code-like identifiers or literal strings that alter token counts,
banned-substring checks, or source-order assertions, and MUST NOT remove tokens those
tests require.

#### Scenario: HTTP structure test stays green

- **WHEN** `packages/core/tests/http-server-structure.test.ts` runs
- **THEN** `buildApp()` remains fewer than 100 lines, the exact match counts for
  `await this.readJsonBody(c)`, `c.req.json()`, `"Invalid JSON body"`, and
  `process.env.TZ ?? null` are unchanged, and the `biome-ignore` stays immediately
  above `isAuthorized`

#### Scenario: Source-inspecting suites stay green

- **WHEN** the `http-server-structure`, `engine-wiring`, `state-events`,
  `state-manager-persistence`, `device-state-store-persistence`, `device-registry`,
  `homekit-accessory-catalog`, and `weather-services` test files run
- **THEN** all pass without modification

#### Scenario: Rewording introduces no banned identifier

- **WHEN** comments in guarded files are checked against the source assertions
- **THEN** `device-registry.ts` contains none of `readJsonWithBackup`, `writeJsonAtomically`,
  `mkdir`, `dirname`, `scheduleSave`, `flush(`, `flushTimer`, `saveChain`, `scheduleFlush`,
  or `performSave`; `state-manager.ts` and `device-state-store.ts` contain none of
  `flushTimer`, `saveChain`, `scheduleFlush`, `performSave`, `readJsonWithBackup`, or
  `writeJsonAtomically`; `homekit-accessory-catalog.ts` contains none of `flushTimer`,
  `saveChain`, `scheduleFlush`, `performSave`, `performWrite`, `write(`; the weather
  services contain none of `cacheTtlMs`, `fetchedAt`, `fetchData`, `fetchOneCall`,
  `this.cache`, or a `cache` declaration; `index.ts` contains none of `engine-wiring`,
  `buildEngineWiring`, `wireStateEvents`, or `state-events`; `engine-wiring.ts` contains
  none of `AUTOMATION_ENABLED_PREFIX`, `ROOM_PREFIX`, `ROOM_ASSIGNMENT_PREFIX`,
  `WALL_PREFIX`, `isReservedStateKey`, or `onAnyChange`; and `engine.ts` contains none
  of those symbols, `wireStateEvents`, `resolveService`, or `WELL_KNOWN`

### Requirement: Verification Gates Pass

The change MUST pass `bun run typecheck`, `bun run check:ci`, and `bun run test` with no
source-code change. These gates plus a `git diff -- packages/core/src` review are the
acceptance proof, because no test file is added or modified.

#### Scenario: Workspace gates pass

- **WHEN** `bun run typecheck && bun run check:ci && bun run test` runs after the cleanup
- **THEN** every command exits 0 and no test file was modified

#### Scenario: Diff review confirms comment-only

- **WHEN** the final `git diff -- packages/core/src` is reviewed
- **THEN** every changed hunk adds, edits, or removes only comment lines and no
  executable line changed

### Requirement: Release Changeset

A Changeset under `.changeset/` MUST record a patch release for `@ts-ha/core` only,
summarising the comment-only cleanup and stating that no executable code, API, or
behaviour changed.

#### Scenario: The Changeset scopes only @ts-ha/core

- **WHEN** the new changeset file is inspected
- **THEN** its front matter contains `"@ts-ha/core": patch` and no other package, and
  its summary states the cleanup is comment-only with no behaviour change
