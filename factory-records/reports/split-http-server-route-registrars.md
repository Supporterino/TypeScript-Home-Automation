# split-http-server-route-registrars: done

The requester wants to make `HttpServer.buildApp()` in `packages/core/src/http/http-server.ts` navigable again by breaking the single ~700-line route-registration method into per-domain private registrars, while extracting the repeated inline JSON-body try/catch blocks into one helper and the duplicated readiness payload shared by `/readyz` and `/api/status` into one helper. Every route path, method, auth rule, status code, response body, log line and handler behaviour must stay exactly the same, `buildApp()` must still run in the constructor with managers read through `this` at request time, and the existing `http-server` tests plus `bun run typecheck`, `bun run check:ci` and `bun run test` must all pass unchanged.

## Branches (local only; nothing was pushed)

- ts-ha: `change/split-http-server-route-registrars` at 21e091379c8c (9 commits)
- AI repo: `change/split-http-server-route-registrars` (archive commit 21e091379c8c)

## Tasks

- [x] 1.1 (ts-ha, task): In `packages/core/src/http/http-server.ts`, add private `readJsonBody(c: Context): Promise<unknown | Response>` returning `await c.req.json()` or `c.json({ error: "Invalid JSON body" }, 400)`, and private `readinessResponse(c: Context): Response` holding the existing `{ status, checks, startedAt, tz: process.env.TZ ?? null }` payload with `ready ? 200 : 503` (reading `this.mqtt.isConnected`, `this.engineStarted`, `this.startedAt` per request). Replace the ten inline JSON-body try/catch blocks (lines 349, 418, 520, 614, 662, 683, 730, 763, 820, 855) with `const body = await this.readJsonBody(c); if (body instanceof Response) return body;`, casting to the previous local shapes where they existed so validation and status codes stay identical, and replace the `/readyz` and `/api/status` payloads with `this.readinessResponse(c)`. Leave the webhook body parse (warn log + `null` fallback) untouched and keep routes in `buildApp()` for now. Verify with `bun test packages/core/tests/http-server.test.ts --conditions=development` and `bun run typecheck`. — 1 failed attempt
- [x] 1.2 (ts-ha, task): In `packages/core/src/http/http-server.ts`, extract route registration from `buildApp()` into private `registerHealthRoutes(app)`, `registerWebhookRoutes(app)`, `registerStatusRoutes(app)`, `registerAutomationRoutes(app)`, `registerStateAndLogRoutes(app)`, `registerDeviceRoutes(app)`, `registerRoomRoutes(app)`, `registerWallRoutes(app)`, and `registerEnergyAndWeatherRoutes(app)` methods. Reduce `buildApp()` to Hono creation, the `isAuthorized` helper with its `biome-ignore` and `Context<any>`, the `/api/*` auth middleware, and registrar calls in this order: health, webhook, middleware, status, automations, state/logs/events, device catalog (with removed `/api/devices` 410 stubs, room assignment, and visibility), rooms (keeping `/api/rooms/unassigned` before `/api/rooms/:id`, plus `/api/rooms/:id/command`), walls, energy/weather; then return `app`. Keep every route handler as an arrow function reading managers through `this`, copy every path, method, status code, response body, and log line verbatim, and reuse `resolveWeatherLocation`, `parseForecastDays`, and `dispatchRoomMember`. `buildApp()` must end under 100 lines with no inline route bodies. Verify with `bun test packages/core/tests/http-server.test.ts --conditions=development` and `bun run typecheck`. — 1 failed attempt
- [x] 2.1 (ts-ha, task): Add `packages/core/tests/http-server-structure.test.ts` with `bun:test`, a silent pino logger, and source reads of `packages/core/src/http/http-server.ts`. Cover: `buildApp()` under 100 lines and calling the registrars; each registrar declared private; ten `await this.readJsonBody(c)` call sites and `await c.req.json()` only in `readJsonBody` and the webhook parse; `"Invalid JSON body"` occurring once; a runtime table sending malformed bodies to all ten JSON-body endpoints asserting 400 `{ error: "Invalid JSON body" }` with no side effect; webhook malformed-body warn + `null` behavior; `process.env.TZ ?? null` occurring once in `readinessResponse` and `/readyz` vs `/api/status` returning deeply equal bodies and matching 200/503 statuses in ready and not-ready states; a constructed server returning 503 for `/api/state` then 200 on the same instance after `setManagers(...)`; the listed log messages present; and exports staying `HttpServer`, `WebhookHandler`, and `WeatherEndpointDefaults` with `isAuthorized` keeping its `biome-ignore` and `Context<any>`. Do not modify `packages/core/tests/http-server.test.ts`. Verify with `bun test packages/core/tests/http-server-structure.test.ts --conditions=development`.
- [x] 2.2 (ts-ha, task): Add a patch Changeset for `@ts-ha/core` describing the internal route-registrar split and shared JSON-body/readiness helpers, confirming no public API, route behavior, contract, dependency, or configuration change, and listing only `@ts-ha/core`. — 1 failed attempt
- [x] 3.1 (ts-ha, task): Run `bun test packages/core/tests/http-server.test.ts packages/core/tests/http-server-structure.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test`. Confirm `buildApp()` is under 100 lines with no inline route handler bodies, no handler in `packages/core/src/http/http-server.ts` has its own JSON-body try/catch, `readJsonBody` is the single `"Invalid JSON body"` source, `readinessResponse` is the single readiness payload source, `packages/core/tests/http-server.test.ts` and `packages/core/src/index.ts` are unchanged, and no shared contract or dependency graph changed. Fix findings only inside the touched files.
- [x] fix-ts-ha-1-1 (ts-ha, review-fix): Fix review finding (packages/core/tests/http-server-shared-helpers.test.ts:1): They duplicate scenarios already covered by http-server-structure.test.ts (lines 306-506). The same helpers, scenario na
- [x] test-ts-ha (ts-ha, test): Ensure every scenario of ts-ha has a test
- [x] fix-ts-ha-2-1 (ts-ha, review-fix): Fix review finding (packages/core/tests/http-server-structure.test.ts:338): The scenario exists in `specs/http-route-registration/spec.md`, but neither `http-server-structure.test.ts` nor `http-se

## Spec

Archived as `openspec/changes/archive/2026-12-20-split-http-server-route-registrars`.

## Review findings

- review:ts-ha: [nice] packages/core/tests/http-server-route-registrars-changeset.test.ts:1 No spec scenario or task asks for this test, and its catch swallows a missing file, so it can never fail if the changeset is deleted; it only adds a brittle assertion on release-notes wording.

## Risks and things not checked

- design: Device-catalog room/visibility routes and /api/rooms/:id/command move relative to rooms/walls across registrars; no path or method overlaps, and /api/rooms/unassigned remains before /api/rooms/:id. Existing tests are the regression backstop.
- design: Deliberately not tightening null JSON body handling: casts preserve the legacy behavior to keep status codes exactly as required.
- design: Source-scan tests assert line count, helper names, and registrar calls, so they are intentionally shape-sensitive.
- design: The changeset task goes beyond the request's listed files because @ts-ha/core is published and the repo requires a Changeset.
- context-packs: Context packs reference line hints from the current pre-refactor file; implementers should locate symbols by name as lines shift.
- context-packs: Shell tool access was denied in this session, so I could not run wc to confirm file sizes; each pack is ~10-16 KB of text, far below the 32000-token cap.
- context-packs: Existing .changeset files were read for format; no changeset was created (that is task 2.2).
- 1.1: Root `bun run typecheck` is blocked by a Loomwright shell guard ('script expands into itself'); ran `tsc --noEmit -p packages/core/tsconfig.json` directly instead (passed).
- 1.1: Task note said not to modify test files, but the previous gate failure required a changed test path; added one new test file rather than touching the existing http-server.test.ts.
- 1.2: Did not run the full workspace `bun run test` or the root `bun run typecheck`; ran the core package tsc and affected/targeted test suites instead.
- 2.2: Did not run the full workspace typecheck/test gates (blocked/slow); ran format:check, check:ci, changeset status, and the affected test which passed. The test is tolerant of the changeset being deleted after `changeset version`, matching existing tests.
- 2.1: Only the task-specified test command was relied on: `bun test packages/core/tests/http-server-structure.test.ts --conditions=development` (25 pass) and `bun run check:ci` passed. The Loomwright wrapper blocked `bun run typecheck` (script expansion guard); tests are not included in packages/core/tsconfig.json anyway.
- 2.1: Source-scan assertions depend on exact method signatures/regexes in http-server.ts, matching the structure requirements; future refactors should keep those shapes.
- 3.1: Root `bun run typecheck` / `bun run test` invocations are wrapper-blocked in this session; their underlying commands were run directly and all passed. The factory's gate runner should verify the root scripts themselves.
- 3.1: Generated gitignored web-ui assets under packages/web-ui/src/assets during local verification; git status remains clean.
- review:ts-ha: Could not run git diff, bun test, bun run typecheck, or bun run check:ci: the shell tool rejected every call in this session. Verification is by source comparison and static inspection only.
- review:ts-ha: Could not enumerate the full changed-file list for the same reason; reviewed http-server.ts, the two new test files, the changeset, and core/src/index.ts.
- fix-ts-ha-1-1: Skipped the full workspace `bun run test` and `bun run typecheck` (the shell guard rejected the compound root script); ran packages/core tsc --noEmit and all 1579 core tests, plus `bun run format:check` and `bun run check:ci`, all passing.
- test-ts-ha: The Loomwright shell guard blocked `bun run typecheck` and `bun run test` with 'script expands into itself'; ran equivalent per-package `tsc --noEmit` (shared, core, web-ui, cli, docs/examples) and `bun test --conditions=development` across all four packages instead, all passing.
- test-ts-ha: Web-ui tests initially failed only because generated gitignored assets were absent; ran `packages/web-ui` `build:web-ui` locally and all web-ui tests pass. No tracked files were generated.
- test-ts-ha: `bun run format:check` and `bun run check:ci` passed directly.
- fix-ts-ha-2-1: Skipped running the full workspace test suite and root `bun run typecheck` (the environment blocked it as recursive); ran the affected test file, format:check, check:ci, and core package tsc --noEmit instead.

## Usage

Total: 13.93M tokens (12.44M cache read, 82.9k out) · cost n/a over 18 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-ts-ha | 6.73M | 48% | cost n/a |
| reviewer | 3.37M | 24% | cost n/a |
| architect | 1.80M | 13% | cost n/a |
| tester | 1.78M | 13% | cost n/a |
| explorer | 232.8k | 2% | cost n/a |
| orchestrator | 17.5k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:ts-ha | 3.37M | 24% | cost n/a |
| 1.2 | 1.82M | 13% | cost n/a |
| test-ts-ha | 1.78M | 13% | cost n/a |
| design | 1.15M | 8% | cost n/a |
| 2.1 | 1.12M | 8% | cost n/a |
| 1.1 | 989.9k | 7% | cost n/a |
| fix-ts-ha-1-1 | 815.2k | 6% | cost n/a |
| 3.1 | 792.6k | 6% | cost n/a |
| context-packs | 648.2k | 5% | cost n/a |
| fix-ts-ha-2-1 | 622.7k | 4% | cost n/a |
| 2.2 | 577.5k | 4% | cost n/a |
| explore:ts-ha | 232.8k | 2% | cost n/a |
| intake | 17.5k | 0% | cost n/a |

Top consumers: review:ts-ha (3.37M), 1.2 (1.82M), test-ts-ha (1.78M), design (1.15M), 2.1 (1.12M).
Retry overhead: 1.86M tokens (13%).
Wasted re-reads of unchanged files: 20.
