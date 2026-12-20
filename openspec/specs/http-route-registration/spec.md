# http-route-registration Specification

## Purpose

TBD - created by archiving change split-http-server-route-registrars. Update Purpose after archive.

## Requirements

### Requirement: Layered App Builder

`HttpServer.buildApp()` MUST create the Hono app, declare the auth helper,
install the `/api/*` auth middleware, and delegate every route to private
per-domain registrar methods. It MUST stay under 100 lines, contain no inline
route handler bodies, and still run in the constructor.

#### Scenario: buildApp delegates to per-domain registrars

- **WHEN** `packages/core/src/http/http-server.ts` is inspected
- **THEN** `private buildApp(): Hono` is fewer than 100 lines, calls
  `registerHealthRoutes(app)`, `registerAutomationRoutes(app)`,
  `registerStateAndLogRoutes(app)`, `registerDeviceRoutes(app)`,
  `registerRoomRoutes(app)`, `registerWallRoutes(app)`, and
  `registerEnergyAndWeatherRoutes(app)` (plus the webhook and status
  registrars), and registers no route handler inline

#### Scenario: Construction still builds the app

- **WHEN** `new HttpServer(8080, mqtt, token, logger)` is constructed
- **THEN** its `fetch` handler serves the registered routes with no extra
  initialization call

### Requirement: Per-Domain Route Registrars

Routes MUST be grouped into private registrars by domain: health probes,
webhooks, status, automations, state/logs/events, device catalog (including the
removed `/api/devices` 410 stubs, command, room assignment, and visibility),
rooms (including `/api/rooms/unassigned` before `/api/rooms/:id`, and
`/api/rooms/:id/command`), walls, and energy/weather. Every path, method, and
handler body MUST stay equivalent.

#### Scenario: Route inventory is unchanged

- **WHEN** a client requests every documented path and method exercised by
  `packages/core/tests/http-server.test.ts`
- **THEN** each returns the same status code and response body as before the
  refactor, and that test file passes unchanged

#### Scenario: Room literal path stays ahead of the room id route

- **WHEN** `registerRoomRoutes` is inspected
- **THEN** `app.get("/api/rooms/unassigned", ...)` is registered before any
  `/api/rooms/:id` route

#### Scenario: Health and webhook stay unauthenticated while API routes stay gated

- **WHEN** a token is configured and a client requests `/healthz`, `/readyz`,
  or `/webhook/*` without credentials, and any `/api/*` route without credentials
- **THEN** the probes and webhook succeed and the API request is rejected with
  401

### Requirement: Shared JSON Body Reader

`HttpServer` MUST provide a private
`readJsonBody(c: Context): Promise<unknown | Response>` returning either the
parsed JSON body or `c.json({ error: "Invalid JSON body" }, 400)`. Every handler
that parses a JSON request body MUST call it and return the response when the
result is a `Response`; no handler may keep an inline `await c.req.json()`
try/catch. The webhook body parse MUST stay separate.

#### Scenario: Malformed JSON returns the shared 400 response

- **WHEN** a client sends a malformed JSON body to a JSON-body endpoint such as
  `PUT /api/automations/:name/enabled`, `POST /api/automations/:name/trigger`,
  `PUT /api/state/:key`, `POST /api/device-catalog/:qualifiedId/command`,
  `POST /api/rooms`, `PUT /api/rooms/:id`, `POST /api/walls`,
  `PUT /api/walls/:name`, `POST /api/rooms/:id/command`, or
  `PUT /api/device-catalog/:qualifiedId/room`
- **THEN** the response is 400 with `{ "error": "Invalid JSON body" }` and the
  handler performs no side effect

#### Scenario: No inline JSON try/catch remains in the server

- **WHEN** `packages/core/src/http/http-server.ts` is inspected
- **THEN** `await c.req.json()` appears only inside `readJsonBody` and the
  webhook body parse, the `"Invalid JSON body"` message appears once, and ten
  handlers call `await this.readJsonBody(c)` and return when it yields a
  `Response`

#### Scenario: Webhook body parsing keeps its warn and null fallback

- **WHEN** a webhook request carries an unparseable body
- **THEN** the server logs the existing webhook body warning and invokes the
  handler with `body: null`, as before

### Requirement: Single Readiness Response

`/readyz` and `/api/status` MUST both respond through one private
`readinessResponse(c: Context)` helper. It MUST return
`{ status, checks: { mqtt, engine }, startedAt, tz }` with status
`"ready"` or `"not ready"`, `tz: process.env.TZ ?? null`, and HTTP 200 only when
MQTT is connected and the engine is started, otherwise 503.

#### Scenario: Both probes return the identical payload

- **WHEN** `/readyz` and `/api/status` are requested against the same ready
  server, and again against the same not-ready server
- **THEN** each pair has deeply equal JSON bodies, and both responses are 200
  when ready and 503 when not ready

#### Scenario: Readiness payload is built in one place

- **WHEN** `packages/core/src/http/http-server.ts` is inspected
- **THEN** `process.env.TZ ?? null` appears once, inside `readinessResponse`,
  and both route handlers return `this.readinessResponse(c)`

### Requirement: Request-Time Wiring Preserved

Handlers MUST read managers and services through `this` at request time so
`setManagers`, `setDeviceSources`, `setRoomManager`, `setWallManager`,
`setDeviceVisibility`, `setEnergyAggregator`, `setWeatherService`,
`setEventStream`, and `setEngineStarted` keep working after construction. Every
existing log message and log payload shape MUST be unchanged.

#### Scenario: Managers wired after construction take effect

- **WHEN** a server is constructed, returns 503 for `/api/state`, and
  `setManagers(...)` is then called on the same instance
- **THEN** the next `GET /api/state` on that instance returns 200 with the
  manager's state

#### Scenario: Existing log lines and payloads are unchanged

- **WHEN** `packages/core/src/http/http-server.ts` is inspected
- **THEN** the log messages `"State set via API"`, `"State deleted via API"`,
  `"Manual trigger via API"`, `"Webhook route registered"`, `"Webhook triggered"`,
  `"Webhook handler error"`, `"Weather service request failed"`, and
  `"Room batch command dispatch failed"` are present with their existing fields

### Requirement: Behavior-Preserving Refactor Constraints

The refactor MUST keep the `isAuthorized` `biome-ignore` comment and
`Context<any>` typing, `.js` relative imports, and all public method signatures
and exports. It MUST change no shared contract, dependency edge, route, status
code, response body, or configuration.

#### Scenario: Public surface is unchanged

- **WHEN** `packages/core/src/http/http-server.ts` and
  `packages/core/src/index.ts` are inspected
- **THEN** `HttpServer`, `WebhookHandler`, and `WeatherEndpointDefaults` are
  still the only exports from the module, no new export is added, and
  `buildApp`, `readJsonBody`, `readinessResponse`, and the registrars are
  private

#### Scenario: Existing auth coding pattern is retained

- **WHEN** the `isAuthorized` helper in `http-server.ts` is inspected
- **THEN** it still carries the `biome-ignore lint/suspicious/noExplicitAny`
  comment and the `Context<any>` parameter type
