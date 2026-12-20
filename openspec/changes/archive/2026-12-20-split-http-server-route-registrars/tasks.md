## 1. HttpServer helpers and registrars

- [x] 1.1 In `packages/core/src/http/http-server.ts`, add private `readJsonBody(c: Context): Promise<unknown | Response>` returning `await c.req.json()` or `c.json({ error: "Invalid JSON body" }, 400)`, and private `readinessResponse(c: Context): Response` holding the existing `{ status, checks, startedAt, tz: process.env.TZ ?? null }` payload with `ready ? 200 : 503` (reading `this.mqtt.isConnected`, `this.engineStarted`, `this.startedAt` per request). Replace the ten inline JSON-body try/catch blocks (lines 349, 418, 520, 614, 662, 683, 730, 763, 820, 855) with `const body = await this.readJsonBody(c); if (body instanceof Response) return body;`, casting to the previous local shapes where they existed so validation and status codes stay identical, and replace the `/readyz` and `/api/status` payloads with `this.readinessResponse(c)`. Leave the webhook body parse (warn log + `null` fallback) untouched and keep routes in `buildApp()` for now. Verify with `bun test packages/core/tests/http-server.test.ts --conditions=development` and `bun run typecheck`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/http/http-server.ts

- [x] 1.2 In `packages/core/src/http/http-server.ts`, extract route registration from `buildApp()` into private `registerHealthRoutes(app)`, `registerWebhookRoutes(app)`, `registerStatusRoutes(app)`, `registerAutomationRoutes(app)`, `registerStateAndLogRoutes(app)`, `registerDeviceRoutes(app)`, `registerRoomRoutes(app)`, `registerWallRoutes(app)`, and `registerEnergyAndWeatherRoutes(app)` methods. Reduce `buildApp()` to Hono creation, the `isAuthorized` helper with its `biome-ignore` and `Context<any>`, the `/api/*` auth middleware, and registrar calls in this order: health, webhook, middleware, status, automations, state/logs/events, device catalog (with removed `/api/devices` 410 stubs, room assignment, and visibility), rooms (keeping `/api/rooms/unassigned` before `/api/rooms/:id`, plus `/api/rooms/:id/command`), walls, energy/weather; then return `app`. Keep every route handler as an arrow function reading managers through `this`, copy every path, method, status code, response body, and log line verbatim, and reuse `resolveWeatherLocation`, `parseForecastDays`, and `dispatchRoomMember`. `buildApp()` must end under 100 lines with no inline route bodies. Verify with `bun test packages/core/tests/http-server.test.ts --conditions=development` and `bun run typecheck`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/src/http/http-server.ts

## 2. Tests and release

- [x] 2.1 Add `packages/core/tests/http-server-structure.test.ts` with `bun:test`, a silent pino logger, and source reads of `packages/core/src/http/http-server.ts`. Cover: `buildApp()` under 100 lines and calling the registrars; each registrar declared private; ten `await this.readJsonBody(c)` call sites and `await c.req.json()` only in `readJsonBody` and the webhook parse; `"Invalid JSON body"` occurring once; a runtime table sending malformed bodies to all ten JSON-body endpoints asserting 400 `{ error: "Invalid JSON body" }` with no side effect; webhook malformed-body warn + `null` behavior; `process.env.TZ ?? null` occurring once in `readinessResponse` and `/readyz` vs `/api/status` returning deeply equal bodies and matching 200/503 statuses in ready and not-ready states; a constructed server returning 503 for `/api/state` then 200 on the same instance after `setManagers(...)`; the listed log messages present; and exports staying `HttpServer`, `WebhookHandler`, and `WeatherEndpointDefaults` with `isAuthorized` keeping its `biome-ignore` and `Context<any>`. Do not modify `packages/core/tests/http-server.test.ts`. Verify with `bun test packages/core/tests/http-server-structure.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1, 1.2
  - touches: packages/core/tests/http-server-structure.test.ts

- [x] 2.2 Add a patch Changeset for `@ts-ha/core` describing the internal route-registrar split and shared JSON-body/readiness helpers, confirming no public API, route behavior, contract, dependency, or configuration change, and listing only `@ts-ha/core`.
  - repo: ts-ha
  - deps: 1.2
  - touches: .changeset/*.md

## 3. Verification

- [x] 3.1 Run `bun test packages/core/tests/http-server.test.ts packages/core/tests/http-server-structure.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test`. Confirm `buildApp()` is under 100 lines with no inline route handler bodies, no handler in `packages/core/src/http/http-server.ts` has its own JSON-body try/catch, `readJsonBody` is the single `"Invalid JSON body"` source, `readinessResponse` is the single readiness payload source, `packages/core/tests/http-server.test.ts` and `packages/core/src/index.ts` are unchanged, and no shared contract or dependency graph changed. Fix findings only inside the touched files.
  - repo: ts-ha
  - deps: 1.2, 2.1, 2.2
  - touches: packages/core/src/http/http-server.ts, packages/core/tests/http-server-structure.test.ts, .changeset/*.md
