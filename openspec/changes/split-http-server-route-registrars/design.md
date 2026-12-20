## Context

`HttpServer` (`packages/core/src/http/http-server.ts`) calls
`this.honoApp = this.buildApp()` in its constructor (line 91). `buildApp()`
spans lines 224–944 and registers everything inline:

- `isAuthorized` helper with `biome-ignore` and `Context<any>` (231–239)
- `/healthz` and `/readyz` (243–257)
- `/webhook/*` with its own warn-log + `null` body fallback (261–303)
- the `/api/*` auth middleware (307–310), which must be registered before every
  `/api` route
- `/api/status` (314–326)
- automations (330–491), state (495–544), logs (548–566), events (570–573)
- removed `/api/devices` 410 stubs (580–583), device catalog list/get/command
  (585–638)
- rooms (644–705) with `/api/rooms/unassigned` deliberately before any
  `/api/rooms/:id` route
- walls (712–806), `/api/rooms/:id/command` (810–846), device-catalog room
  assignment (850–876), visibility (883–895), energy (902–905), weather
  (912–941)

Ten handlers repeat `let <body>; try { <body> = await c.req.json(); } catch {
return c.json({ error: "Invalid JSON body" }, 400); }`: lines 349, 418, 520,
614, 662, 683, 730, 763, 820, and 855. Their post-parse local types differ:
`{ enabled?: unknown }`, `{ type: string; [key: string]: unknown }`, `unknown`,
`unknown`, `{ name?: unknown }` twice, `unknown` twice, `unknown`, and
`{ roomId?: unknown }`. The webhook body parse (273–282) is different on
purpose: it warns, logs the failure, and falls back to `null`.

The readiness payload `{ status, checks: { mqtt, engine }, startedAt,
tz: process.env.TZ ?? null }` with `ready ? 200 : 503` is duplicated verbatim
in `/readyz` (245–257) and `/api/status` (314–326).

All handlers are arrow functions reading managers through `this` at request
time; callers wire them after construction via `setManagers`,
`setDeviceSources`, `setRoomManager`, `setWallManager`, `setDeviceVisibility`,
`setEnergyAggregator`, `setWeatherService`, `setEventStream`, and
`setEngineStarted`. Existing `packages/core/tests/http-server.test.ts` and
`engine.test.ts` pin the route surface, auth, status codes, and wiring order.

## Decisions

### D1 — Private per-domain registrar methods called from `buildApp`

`buildApp()` keeps Hono creation, the `isAuthorized` helper, the `/api/*`
middleware, and calls to private `register*Routes(app: Hono): void` methods.
The seven registrars named in the request are used, plus two more so
`buildApp()` contains no route handler bodies while keeping middleware order:

- `registerHealthRoutes`: `/healthz`, `/readyz`
- `registerWebhookRoutes`: `/webhook/*` (called before the API middleware)
- `registerStatusRoutes`: `/api/status` (called after the API middleware)
- `registerAutomationRoutes`
- `registerStateAndLogRoutes`: state CRUD, logs, events
- `registerDeviceRoutes`: removed `/api/devices` stubs, device catalog
  list/get/command, device-catalog room assignment, and visibility
- `registerRoomRoutes`: rooms CRUD, `/api/rooms/unassigned` before any
  `/api/rooms/:id` route, and `/api/rooms/:id/command`
- `registerWallRoutes`
- `registerEnergyAndWeatherRoutes`: energy and weather

Call order in `buildApp()`:
`registerHealthRoutes`, `registerWebhookRoutes`, `app.use("/api/*", ...)`,
`registerStatusRoutes`, `registerAutomationRoutes`,
`registerStateAndLogRoutes`, `registerDeviceRoutes`, `registerRoomRoutes`,
`registerWallRoutes`, `registerEnergyAndWeatherRoutes`, then `return app`.

Handlers stay arrow callbacks inside each registrar, so `this` is the server
instance and managers are read at request time. Early `return` when the
registrar is called as `this.registerX(app)` keeps the method's `this` for any
outer arrow only; the arrows close over the registrar invocation's `this`,
which is the instance. Registrars take the app as an argument rather than
creating one so `buildApp()` keeps the single middleware ordering point.
Rejected: moving routes into separate files (out of scope); one registrar per
contiguous source block (over-fits file layout and would split domains);
arrow-valued class fields (the TypeScript bar prefers methods, and methods
called as `this.registerX(app)` retain the instance).

Moving the device-catalog room-assignment and visibility routes into
`registerDeviceRoutes` reorders them relative to rooms/walls, and moving
`/api/rooms/:id/command` into `registerRoomRoutes` reorders it relative to
walls. No paths or methods overlap across those groups, and every
literal-before-parameter constraint inside a group is preserved (notably
`/api/rooms/unassigned` before `/api/rooms/:id`). Health and webhooks stay
ahead of the `/api/*` middleware; all `/api` routes stay behind it.

### D2 — `readJsonBody` plus preserved local casts

```ts
private async readJsonBody(c: Context): Promise<unknown | Response> {
  try {
    return await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
}
```

Each of the ten call sites becomes:

```ts
const body = await this.readJsonBody(c);
if (body instanceof Response) return body;
```

For the sites that previously declared a typed local, cast the `unknown` to
the same local shape right after the `Response` guard (`{ enabled?: unknown }`,
`{ type: string; [key: string]: unknown }`, `{ name?: unknown }`,
`{ roomId?: unknown }`) so the existing validation and its runtime behavior —
including a JSON `null` body reaching the prior property access — stay exactly
as before. Sites that previously used `unknown` keep their existing object
guards. Do not add new object guards that would convert a formerly throwing
path into a new 400. Rejected: a `{ ok, body }` discriminated union (more
ceremony than `instanceof Response`; the request fixes the signature); a helper
that throws (changes catch paths); routing the webhook body parse through it
(drops the warn log and `null` fallback).

### D3 — `readinessResponse` owns the single readiness payload

```ts
private readinessResponse(c: Context): Response {
  const checks = { mqtt: this.mqtt.isConnected, engine: this.engineStarted };
  const ready = checks.mqtt && checks.engine;
  return c.json(
    {
      status: ready ? "ready" : "not ready",
      checks,
      startedAt: this.startedAt,
      tz: process.env.TZ ?? null,
    },
    ready ? 200 : 503,
  );
}
```

`/readyz` and `/api/status` handlers become `(c) => this.readinessResponse(c)`.
Checks and `startedAt` are read per request, so the payload cannot be a shared
constant. Rejected: returning a `[body, status]` tuple (Hono's `c.json` takes
both directly); keeping the two inline copies (the duplication being removed).

### D4 — Wiring order and typing preserved

`buildApp()` is still called once from the constructor. All handlers remain
arrow functions that reference `this.stateManager`, `this.automationManager`,
`this.logBuffer`, `this.deviceSources`, `this.roomManager`, `this.wallManager`,
`this.deviceVisibility`, `this.energyAggregator`, `this.weatherService`,
`this.weatherDefaults`, and `this.eventStreamHub` at request time, so the
existing `set*()` call order after construction remains valid. Every route's
path, HTTP method, auth rule, status code, response body, and log line is
copied verbatim; existing private helpers (`resolveWeatherLocation`,
`parseForecastDays`, `dispatchRoomMember`) are reused, not duplicated. The
`biome-ignore` comment and `Context<any>` typing on `isAuthorized` stay.

### D5 — Tests

Add `packages/core/tests/http-server-structure.test.ts` using `bun:test`, a
silent pino logger, and source reads of `http-server.ts`. It covers:

1. `buildApp()` is under 100 lines, calls the registrar methods, and contains
   no inline route registration or `await c.req.json()`.
2. Each registrar is declared private, the ten body-reading handlers call
   `await this.readJsonBody(c)`, `await c.req.json()` appears only in
   `readJsonBody` and the webhook parse, and `"Invalid JSON body"` appears once.
3. The webhook parse still logs its warning and passes `null` on a malformed
   body.
4. Every one of the ten JSON-body endpoints returns 400 with
   `{ error: "Invalid JSON body" }` on a malformed body (with managers/stubs
   wired so the request reaches parsing), and performs no side effect.
5. `readinessResponse` is the single site of `process.env.TZ ?? null`;
   `/readyz` and `/api/status` return deeply equal bodies and matching 200/503
   statuses for both ready and not-ready server states.
6. Request-time wiring: a freshly constructed server returns 503 for
   `/api/state`, and after `setManagers(...)` the same instance returns 200.
7. Log messages and payload field names listed in the spec remain present in
   the source; `HttpServer`, `WebhookHandler`, and `WeatherEndpointDefaults`
   remain the module's exports, and `isAuthorized` keeps its `biome-ignore`
   and `Context<any>`.

`packages/core/tests/http-server.test.ts`, `engine.test.ts`, and the other
existing suites stay unchanged and are the behavioral regression proof.

### D6 — Release

Add a patch Changeset for `@ts-ha/core` describing the internal route-registrar
refactor, confirming no public API, behavior, contract, dependency, or
configuration change. No docs update: `docs/api-reference.md` already describes
the unchanged routes.

## Contract Changes

None. No `@ts-ha/shared` declaration, `scripts/contract-inventory.json` entry,
barrel change, dependency-direction edge, dependency, config/env option, or
on-disk format changes. `readJsonBody`, `readinessResponse`, and the registrars
are private to `HttpServer`.

## Risks / Trade-offs

- **Cross-domain registration order shifts** → Device-catalog room/visibility
  routes and the room batch command move relative to rooms/walls. No path or
  method overlaps across those groups, and literal-before-parameter routes
  within a registrar keep their order; the existing suite is the regression
  backstop.
- **`readJsonBody` returns a `Response` on failure** → Every call site must
  check `instanceof Response` before using the body. The ten-endpoint runtime
  table and source scan catch a missed check.
- **Cast preservation vs. boundary hardening** → Casting to the prior local
  shapes deliberately keeps legacy behavior for a JSON `null` body (no new 400
  branch), because the request requires identical status codes. Tightening that
  is out of scope and would belong in a separate change.
- **Source-scan tests are shape-sensitive** → Line count, helper names, and
  registrar calls are internal structure. They are intentional acceptance
  checks for this refactor; behavioral parity still rests on
  `http-server.test.ts`.
- **Hono typing** → `readJsonBody` and `readinessResponse` take the default
  `Context`; `c.json(...)` returns a `Response`, so `instanceof Response` is
  valid. `bun run typecheck` verifies the handler signatures.
- **Webhook parse is excluded** → Routing it through `readJsonBody` would drop
  its warn log and change malformed-webhook behavior, so it stays direct.
- **Changeset beyond the request's file list** → Added because `@ts-ha/core` is
  a published package and the repo bar requires a Changeset for published
  changes.

## Migration Plan

None. This is a behavior-preserving internal refactor; rollback is a code
revert. No data, config, API, or output migration.

## Open Questions

None. The request fixes the helpers, registrar concerns, constraints, and
acceptance criteria.
