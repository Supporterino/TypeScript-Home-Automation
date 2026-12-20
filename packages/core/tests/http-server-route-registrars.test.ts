import { describe, expect, it, mock } from "bun:test";
import { readFileSync } from "node:fs";
import pino from "pino";
import type { AutomationManager } from "../src/automation-manager.js";
import { HttpServer } from "../src/http/http-server.js";
import { LogBuffer } from "../src/logging/log-buffer.js";
import { StateManager } from "../src/state/state-manager.js";

const logger = pino({ level: "silent" });

function createMockMqtt(connected = true) {
  return {
    isConnected: connected,
  } as unknown as import("../src/mqtt/mqtt-service.js").MqttService;
}

function source(): string {
  return readFileSync(new URL("../src/http/http-server.ts", import.meta.url), "utf8");
}

function methodBody(text: string, signature: string): string {
  const start = text.indexOf(signature);
  if (start === -1) throw new Error(`missing ${signature}`);
  const open = text.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  throw new Error(`unterminated ${signature}`);
}

async function req(server: HttpServer, path: string, init?: RequestInit): Promise<Response> {
  return await server.fetch(new Request(`http://localhost${path}`, init));
}

const REGISTRARS = [
  "registerHealthRoutes",
  "registerWebhookRoutes",
  "registerStatusRoutes",
  "registerAutomationRoutes",
  "registerStateAndLogRoutes",
  "registerDeviceRoutes",
  "registerRoomRoutes",
  "registerWallRoutes",
  "registerEnergyAndWeatherRoutes",
] as const;

describe("HttpServer — layered route registrars", () => {
  const text = source();
  const buildAppBody = methodBody(text, "private buildApp(): Hono");

  it("buildApp delegates to per-domain registrars", () => {
    expect(buildAppBody.split("\n").length).toBeLessThan(100);

    const callOrder = [
      "registerHealthRoutes",
      "registerWebhookRoutes",
      "registerStatusRoutes",
      "registerAutomationRoutes",
      "registerStateAndLogRoutes",
      "registerDeviceRoutes",
      "registerRoomRoutes",
      "registerWallRoutes",
      "registerEnergyAndWeatherRoutes",
    ];
    let cursor = -1;
    for (const name of callOrder) {
      const index = buildAppBody.indexOf(`this.${name}(app)`);
      expect(index).toBeGreaterThan(cursor);
      cursor = index;
    }

    const middlewareIndex = buildAppBody.indexOf('app.use("/api/*"');
    expect(middlewareIndex).toBeGreaterThan(
      buildAppBody.indexOf("this.registerWebhookRoutes(app)"),
    );
    expect(middlewareIndex).toBeLessThan(buildAppBody.indexOf("this.registerStatusRoutes(app)"));

    expect(buildAppBody).not.toMatch(/app\.(get|post|put|delete|all)\(/);
  });

  it("declares every registrar private with the shared app argument", () => {
    for (const name of REGISTRARS) {
      expect(text).toContain(`private ${name}(app: Hono): void`);
    }
  });

  it("Room literal path stays ahead of the room id route", () => {
    const roomsBody = methodBody(text, "private registerRoomRoutes(app: Hono): void");
    const literalIndex = roomsBody.indexOf('app.get("/api/rooms/unassigned"');
    const idIndex = roomsBody.search(/app\.(?:get|post|put|delete)\("\/api\/rooms\/:id/);
    expect(literalIndex).toBeGreaterThanOrEqual(0);
    expect(idIndex).toBeGreaterThan(literalIndex);
    expect(roomsBody).toContain('app.post("/api/rooms/:id/command"');
  });

  it("Construction still builds the app", async () => {
    const server = new HttpServer(8080, createMockMqtt(), "", logger);
    const health = await req(server, "/healthz");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });

    const status = await req(server, "/api/status");
    expect(status.status).toBe(503);
  });

  it("Health and webhook stay unauthenticated while API routes stay gated", async () => {
    const server = new HttpServer(8080, createMockMqtt(), "secret", logger);
    server.setEngineStarted(true);
    const handler = mock(async () => {});
    server.registerWebhook("hook", ["POST"], handler);

    expect((await req(server, "/healthz")).status).toBe(200);
    expect((await req(server, "/readyz")).status).toBe(200);
    expect((await req(server, "/webhook/hook", { method: "POST", body: "{}" })).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect((await req(server, "/api/status")).status).toBe(401);
    expect(
      (await req(server, "/api/status", { headers: { authorization: "Bearer secret" } })).status,
    ).toBe(200);
  });

  it("Managers wired after construction take effect", async () => {
    const server = new HttpServer(8080, createMockMqtt(), "", logger);
    expect((await req(server, "/api/state")).status).toBe(503);

    const automationManager = {
      listAutomations: mock(() => []),
    } as unknown as AutomationManager;
    server.setManagers(
      new StateManager(logger, { persist: false }),
      automationManager,
      new LogBuffer(10),
    );

    const res = await req(server, "/api/state");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: {}, count: 0 });
  });

  it("Existing log lines and payloads are unchanged", () => {
    expect(text).toContain('"State set via API"');
    expect(text).toContain('"State deleted via API"');
    expect(text).toContain('"Manual trigger via API"');
    expect(text).toContain('"Webhook route registered"');
    expect(text).toContain('"Webhook triggered"');
    expect(text).toContain('"Webhook handler error"');
    expect(text).toContain('"Weather service request failed"');
    expect(text).toContain('"Room batch command dispatch failed"');
  });

  it("Public surface and auth pattern are retained", () => {
    const exports = [
      ...text.matchAll(/^export (?:type|interface|class|function|const) (\w+)/gm),
    ].map((match) => match[1]);
    expect(exports).toEqual(["WebhookHandler", "WeatherEndpointDefaults", "HttpServer"]);
    expect(text).toContain(
      "// biome-ignore lint/suspicious/noExplicitAny: Hono context type is parameterised; using any here is safe",
    );
    expect(text).toContain("const isAuthorized = (c: Context<any>): boolean =>");
  });
});
