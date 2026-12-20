## Why

`HttpServer.buildApp()` in `packages/core/src/http/http-server.ts` is a single
~720-line method (lines 224–944) that registers every route inline. The same
JSON-body `try { await c.req.json() } catch` block appears ten times, and the
`/readyz` and `/api/status` readiness payload is duplicated verbatim. Reading or
changing one route means scanning the whole method; extracting per-domain
registrars and the two repeated shapes makes each route local without changing
a single observable response.

## What Changes

- In `packages/core/src/http/http-server.ts`, move route registration out of
  `buildApp()` into private per-domain registrars (`registerHealthRoutes`,
  `registerWebhookRoutes`, `registerStatusRoutes`, `registerAutomationRoutes`,
  `registerStateAndLogRoutes`, `registerDeviceRoutes`, `registerRoomRoutes`,
  `registerWallRoutes`, `registerEnergyAndWeatherRoutes`), each taking the Hono
  `app`.
- Keep `buildApp()` as Hono creation, the `isAuthorized` auth helper (with its
  `biome-ignore` and `Context<any>` typing), the `/api/*` auth middleware, and
  calls to the registrars; it still runs in the constructor and stays under 100
  lines with no inline route handler bodies.
- Add private `readJsonBody(c: Context): Promise<unknown | Response>` returning
  the parsed JSON body or `c.json({ error: "Invalid JSON body" }, 400)`, and
  replace the ten inline try/catch blocks with it. Leave the webhook body parse
  (warn log, `null` fallback) separate.
- Add private `readinessResponse(c: Context)` holding the single readiness
  payload and status choice, used by both `/readyz` and `/api/status`.
- Preserve every route path, method, auth rule, status code, response body, and
  log line; handlers keep reading managers through `this` at request time so
  `set*()` wiring order continues to work.
- Add `packages/core/tests/http-server-structure.test.ts` asserting the
  structural invariants, helper behavior, and payload parity; leave
  `packages/core/tests/http-server.test.ts` unchanged.
- Add a patch Changeset for `@ts-ha/core`.

## Capabilities

### New Capabilities

- `http-route-registration`: per-domain route registration inside `HttpServer`,
  the shared JSON request-body reader, and the single readiness response shared
  by `/readyz` and `/api/status`.

### Modified Capabilities

None. Every endpoint, auth rule, status code, response body, and log line is
preserved, so no existing `http-server` requirement changes.

## Impact

- Repo: `ts-ha`.
- Code: `packages/core/src/http/http-server.ts` only.
- Tests: new `packages/core/tests/http-server-structure.test.ts`; existing
  `packages/core/tests/http-server.test.ts` and `engine.test.ts` stay unchanged
  and remain the regression proof.
- Docs: none. `docs/api-reference.md` already describes the unchanged routes.
- Release: patch Changeset for `@ts-ha/core`.
- APIs/contracts/data: no public API change, no `@ts-ha/shared` contract change,
  no `scripts/contract-inventory.json` entry, no dependency-direction edge, no
  new dependency, no config/env change, and no data migration.
