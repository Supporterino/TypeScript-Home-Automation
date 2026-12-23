## Why

`packages/core/src` has accumulated multi-paragraph JSDoc essays, rationale repeated
next to the code it describes, history narration, and decorative section banners. For
example, `events/state-events.ts` states its routing rule in the JSDoc and repeats it
above the handler, and `services/homekit-service.ts` carries an eleven-line inline
block before the readiness timer. The comments restate code and decisions already
recorded in `docs/` and `openspec/`, making the engine harder to scan and inviting
drift from the documentation.

## What Changes

- Clean comments in every TypeScript file under `packages/core/src` (60 files): remove
  comments that restate the code or the next line, duplicate an enclosing JSDoc or a
  nearby comment, narrate history, or form a section-banner run (`// ─── … ───`,
  `// ---- … ----`).
- Cap remaining JSDoc on exported symbols at one or two sentences, inline comments at a
  single `why` line, and exported-interface field descriptions at one line per field.
- Rewrite, rather than delete, comments that explain a non-obvious guard or workaround
  so the reason survives in one line.
- Keep, compressed to at most two lines each: security rules (never log secrets, PINs,
  or pairing keys), ordering and durability invariants, MQTT/HomeKit identity
  constraints, and consumer-facing markers (`@internal`, `@throws`, `@default`,
  `@deprecated`, `@param`), plus TypeScript directives and `biome-ignore` suppressions.
- Leave executable code, exports, types, tests, formatting, `docs/`, `openspec/`, and
  the `shared`, `cli`, and `web-ui` packages unchanged.
- Add a patch Changeset for `@ts-ha/core` recording the comment-only cleanup with no
  API or behaviour change.

## Capabilities

### New Capabilities

- `source-comments`: comment-hygiene rules for `packages/core/src` — what is deleted,
  length caps, invariants and markers that must survive, the comment-only guarantee,
  and compatibility with the existing source-inspecting tests.

### Modified Capabilities

- None. This is a comment-only change; every existing capability's behaviour and
  requirements remain as written.

## Impact

- Repo: `ts-ha`.
- Code: every `.ts` file under `packages/core/src`; the worst offenders are `engine.ts`,
  `automation-manager.ts`, `http/http-server.ts`, `http/event-stream.ts`,
  `services/homekit-service.ts`, `services/homekit-accessory-catalog.ts`,
  `state/state-manager.ts`, `device-sources/shelly-source.ts`,
  `device-sources/device-state-store.ts`, `device-sources/device-source.ts`, and
  `logging/log-buffer.ts`.
- Tests: no test file changes. Source-inspecting suites (`http-server-structure`,
  `engine-wiring`, `state-events`, `state-manager-persistence`,
  `device-state-store-persistence`, `device-registry`, `homekit-accessory-catalog`,
  `weather-services`) must stay green.
- Release: patch Changeset for `@ts-ha/core` only.
- APIs/contracts/data: no change. Exported symbols and types are identical; only JSDoc
  text in generated declarations changes. No `@ts-ha/shared`, `@ts-ha/cli`,
  `@ts-ha/web-ui`, config, or on-disk format change.
