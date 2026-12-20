import { describe, expect, it, mock } from "bun:test";
import { readFileSync } from "node:fs";
import type { Logger } from "pino";
import pino from "pino";
import type { AutomationManager } from "../src/automation-manager.js";
import type { AggregateDeviceSource } from "../src/device-sources/aggregate.js";
import { HttpServer } from "../src/http/http-server.js";
import { LogBuffer } from "../src/logging/log-buffer.js";
import type { MqttService } from "../src/mqtt/mqtt-service.js";
import type { RoomManager } from "../src/room-manager.js";
import { StateManager } from "../src/state/state-manager.js";
import type { WallManager } from "../src/wall-manager.js";

const logger = pino({ level: "silent" });

const source = readFileSync(new URL("../src/http/http-server.ts", import.meta.url), "utf8");
const indexSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

const REGISTRAR_NAMES = [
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

function methodBlock(text: string, signature: string): string {
  const start = text.indexOf(signature);
  if (start < 0) throw new Error(`Missing method signature: ${signature}`);
  const openBrace = text.indexOf("{", start);
  if (openBrace < 0) throw new Error(`Missing opening brace for: ${signature}`);
  let depth = 0;
  for (let index = openBrace; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  throw new Error(`Unterminated method: ${signature}`);
}

const buildAppBlock = methodBlock(source, "private buildApp(): Hono {");
const readJsonBodyBlock = methodBlock(source, "private async readJsonBody");
const readinessResponseBlock = methodBlock(source, "private readinessResponse");
const healthRoutesBlock = methodBlock(source, "private registerHealthRoutes");
const webhookRoutesBlock = methodBlock(source, "private registerWebhookRoutes");
const statusRoutesBlock = methodBlock(source, "private registerStatusRoutes");
const roomRoutesBlock = methodBlock(source, "private registerRoomRoutes");

function createMockMqtt(connected = true): MqttService {
  return { isConnected: connected } as unknown as MqttService;
}

function req(server: HttpServer, path: string, init?: RequestInit): Promise<Response> {
  return Promise.resolve(server.fetch(new Request(`http://localhost${path}`, init)));
}

function createServerWithState(): { server: HttpServer; state: StateManager } {
  const server = new HttpServer(8080, createMockMqtt(true), "", logger);
  const state = new StateManager(logger, { persist: false });
  return { server, state };
}

function createRecordingLogger(): { logger: Logger; warn: ReturnType<typeof mock> } {
  const warn = mock();
  const recordingLogger = {
    debug: mock(),
    info: mock(),
    warn,
    error: mock(),
    child: () => recordingLogger,
  } as unknown as Logger;
  return { logger: recordingLogger, warn };
}

function createAutomationManagerMock() {
  const spies = {
    start: mock(async () => ({ status: "not_found" as const })),
    stop: mock(async () => "not_found" as const),
    triggerAutomation: mock(async () => "not_found" as const),
    listAutomations: mock(() => []),
    getAutomation: mock(() => null),
  };
  return { manager: spies as unknown as AutomationManager, spies };
}

function createRoomManagerMock(
  rooms: Array<{ id: string; name: string; members: unknown[] }> = [],
) {
  const spies = {
    listRooms: mock(() => rooms),
    createRoom: mock((name: string) => ({
      status: "ok" as const,
      room: { id: "room-1", name },
    })),
    renameRoom: mock((id: string, name: string) => ({
      status: "ok" as const,
      room: { id, name },
    })),
    deleteRoom: mock(() => "ok" as const),
    assignDevice: mock(() => "ok" as const),
    unassignDevice: mock(() => undefined),
    getUnassignedDevices: mock(() => []),
  };
  return { manager: spies as unknown as RoomManager, spies };
}

function createWallManagerMock() {
  const spies = {
    listWalls: mock(() => []),
    getWall: mock(() => null),
    createWall: mock(() => ({ status: "ok" as const, wall: {} })),
    updateWall: mock(() => ({ status: "not_found" as const })),
    deleteWall: mock(() => "not_found" as const),
  };
  return { manager: spies as unknown as WallManager, spies };
}

function createDeviceSourcesMock() {
  const spies = {
    list: mock(() => []),
    get: mock(() => undefined),
    sources: mock(() => []),
    command: mock(async () => ({ status: "ok" as const })),
  };
  return { sources: spies as unknown as AggregateDeviceSource, spies };
}

interface MalformedBodyCase {
  endpoint: string;
  method: string;
  path: string;
  setup: () => { server: HttpServer; assertNoSideEffect: () => void };
}

const malformedBodyCases: MalformedBodyCase[] = [
  {
    endpoint: "PUT /api/automations/:name/enabled",
    method: "PUT",
    path: "/api/automations/auto/enabled",
    setup() {
      const { server, state } = createServerWithState();
      const automations = createAutomationManagerMock();
      server.setManagers(state, automations.manager, new LogBuffer(100));
      return {
        server,
        assertNoSideEffect: () => {
          expect(automations.spies.start).not.toHaveBeenCalled();
          expect(automations.spies.stop).not.toHaveBeenCalled();
        },
      };
    },
  },
  {
    endpoint: "POST /api/automations/:name/trigger",
    method: "POST",
    path: "/api/automations/auto/trigger",
    setup() {
      const { server, state } = createServerWithState();
      const automations = createAutomationManagerMock();
      server.setManagers(state, automations.manager, new LogBuffer(100));
      return {
        server,
        assertNoSideEffect: () => {
          expect(automations.spies.triggerAutomation).not.toHaveBeenCalled();
        },
      };
    },
  },
  {
    endpoint: "PUT /api/state/:key",
    method: "PUT",
    path: "/api/state/my-key",
    setup() {
      const { server, state } = createServerWithState();
      server.setManagers(state, createAutomationManagerMock().manager, new LogBuffer(100));
      return {
        server,
        assertNoSideEffect: () => {
          expect(state.get("my-key")).toBeUndefined();
        },
      };
    },
  },
  {
    endpoint: "POST /api/device-catalog/:qualifiedId/command",
    method: "POST",
    path: "/api/device-catalog/shelly:plug/command",
    setup() {
      const server = new HttpServer(8080, createMockMqtt(true), "", logger);
      const devices = createDeviceSourcesMock();
      server.setDeviceSources(devices.sources);
      return {
        server,
        assertNoSideEffect: () => {
          expect(devices.spies.command).not.toHaveBeenCalled();
        },
      };
    },
  },
  {
    endpoint: "POST /api/rooms",
    method: "POST",
    path: "/api/rooms",
    setup() {
      const server = new HttpServer(8080, createMockMqtt(true), "", logger);
      const rooms = createRoomManagerMock();
      server.setRoomManager(rooms.manager);
      return {
        server,
        assertNoSideEffect: () => {
          expect(rooms.spies.createRoom).not.toHaveBeenCalled();
        },
      };
    },
  },
  {
    endpoint: "PUT /api/rooms/:id",
    method: "PUT",
    path: "/api/rooms/room-1",
    setup() {
      const server = new HttpServer(8080, createMockMqtt(true), "", logger);
      const rooms = createRoomManagerMock();
      server.setRoomManager(rooms.manager);
      return {
        server,
        assertNoSideEffect: () => {
          expect(rooms.spies.renameRoom).not.toHaveBeenCalled();
        },
      };
    },
  },
  {
    endpoint: "POST /api/walls",
    method: "POST",
    path: "/api/walls",
    setup() {
      const server = new HttpServer(8080, createMockMqtt(true), "", logger);
      const walls = createWallManagerMock();
      server.setWallManager(walls.manager);
      return {
        server,
        assertNoSideEffect: () => {
          expect(walls.spies.createWall).not.toHaveBeenCalled();
        },
      };
    },
  },
  {
    endpoint: "PUT /api/walls/:name",
    method: "PUT",
    path: "/api/walls/kitchen",
    setup() {
      const server = new HttpServer(8080, createMockMqtt(true), "", logger);
      const walls = createWallManagerMock();
      server.setWallManager(walls.manager);
      return {
        server,
        assertNoSideEffect: () => {
          expect(walls.spies.updateWall).not.toHaveBeenCalled();
        },
      };
    },
  },
  {
    endpoint: "POST /api/rooms/:id/command",
    method: "POST",
    path: "/api/rooms/room-1/command",
    setup() {
      const server = new HttpServer(8080, createMockMqtt(true), "", logger);
      const rooms = createRoomManagerMock([{ id: "room-1", name: "Office", members: [] }]);
      const devices = createDeviceSourcesMock();
      server.setRoomManager(rooms.manager);
      server.setDeviceSources(devices.sources);
      return {
        server,
        assertNoSideEffect: () => {
          expect(devices.spies.command).not.toHaveBeenCalled();
        },
      };
    },
  },
  {
    endpoint: "PUT /api/device-catalog/:qualifiedId/room",
    method: "PUT",
    path: "/api/device-catalog/shelly:plug/room",
    setup() {
      const server = new HttpServer(8080, createMockMqtt(true), "", logger);
      const rooms = createRoomManagerMock();
      server.setRoomManager(rooms.manager);
      return {
        server,
        assertNoSideEffect: () => {
          expect(rooms.spies.assignDevice).not.toHaveBeenCalled();
        },
      };
    },
  },
];

describe("Layered App Builder", () => {
  it("buildApp delegates to per-domain registrars", () => {
    expect(buildAppBlock.split("\n").length).toBeLessThan(100);

    let cursor = -1;
    for (const name of REGISTRAR_NAMES) {
      const index = buildAppBlock.indexOf(`this.${name}(app)`);
      expect(index).toBeGreaterThan(cursor);
      cursor = index;
    }

    expect(buildAppBlock).not.toMatch(/app\.(get|post|put|delete|all)\(/);

    const webhookIndex = buildAppBlock.indexOf("this.registerWebhookRoutes(app)");
    const authIndex = buildAppBlock.indexOf('app.use("/api/*"');
    const statusIndex = buildAppBlock.indexOf("this.registerStatusRoutes(app)");
    expect(webhookIndex).toBeGreaterThanOrEqual(0);
    expect(authIndex).toBeGreaterThan(webhookIndex);
    expect(statusIndex).toBeGreaterThan(authIndex);
  });

  it("Construction still builds the app", async () => {
    const server = new HttpServer(8080, createMockMqtt(true), "", logger);
    const health = await req(server, "/healthz");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });
    const status = await req(server, "/api/status");
    expect(status.status).toBe(503);
  });
});

describe("Per-Domain Route Registrars", () => {
  it("Route inventory is unchanged", async () => {
    const { server, state } = createServerWithState();
    server.setManagers(state, createAutomationManagerMock().manager, new LogBuffer(100));
    server.setRoomManager(createRoomManagerMock().manager);
    server.setWallManager(createWallManagerMock().manager);
    server.setDeviceSources(createDeviceSourcesMock().sources);

    const inventory: Array<{ method: string; path: string; status: number }> = [
      { method: "GET", path: "/healthz", status: 200 },
      { method: "GET", path: "/readyz", status: 503 },
      { method: "GET", path: "/api/status", status: 503 },
      { method: "GET", path: "/api/automations", status: 200 },
      { method: "GET", path: "/api/state", status: 200 },
      { method: "PUT", path: "/api/state/flag", status: 200 },
      { method: "GET", path: "/api/state/flag", status: 200 },
      { method: "DELETE", path: "/api/state/flag", status: 200 },
      { method: "GET", path: "/api/logs", status: 200 },
      { method: "GET", path: "/api/devices", status: 410 },
      { method: "GET", path: "/api/devices/plug", status: 410 },
      { method: "GET", path: "/api/device-catalog", status: 200 },
      { method: "GET", path: "/api/rooms", status: 200 },
      { method: "GET", path: "/api/rooms/unassigned", status: 200 },
      { method: "GET", path: "/api/walls", status: 200 },
      { method: "GET", path: "/api/energy", status: 503 },
      { method: "GET", path: "/api/weather", status: 404 },
    ];

    for (const entry of inventory) {
      const init: RequestInit | undefined =
        entry.method === "GET"
          ? undefined
          : entry.method === "PUT"
            ? {
                method: entry.method,
                body: "true",
                headers: { "content-type": "application/json" },
              }
            : { method: entry.method };
      const res = await req(server, entry.path, init);
      expect(res.status).toBe(entry.status);
    }
  });

  it("Room literal path stays ahead of the room id route", () => {
    const unassignedIndex = roomRoutesBlock.indexOf('app.get("/api/rooms/unassigned"');
    const idIndex = roomRoutesBlock.search(/app\.(?:get|post|put|delete)\("\/api\/rooms\/:id/);
    expect(unassignedIndex).toBeGreaterThanOrEqual(0);
    expect(idIndex).toBeGreaterThan(unassignedIndex);
    expect(roomRoutesBlock).toContain('app.post("/api/rooms/:id/command"');
  });

  it("Health and webhook stay unauthenticated while API routes stay gated", async () => {
    const server = new HttpServer(8080, createMockMqtt(true), "secret", logger);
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
});

describe("Shared JSON Body Reader", () => {
  it("No inline JSON try/catch remains in the server", () => {
    expect(source.match(/await\s+this\.readJsonBody\(c\)/g) ?? []).toHaveLength(10);
    expect(source.match(/c\.req\.json\(\)/g) ?? []).toHaveLength(2);
    expect(readJsonBodyBlock.match(/c\.req\.json\(\)/g) ?? []).toHaveLength(1);
    expect(webhookRoutesBlock.match(/c\.req\.json\(\)/g) ?? []).toHaveLength(1);
    expect(source.match(/["']Invalid JSON body["']/g) ?? []).toHaveLength(1);
    expect(readJsonBodyBlock).toContain('"Invalid JSON body"');

    const returningCalls = source.match(
      /await this\.readJsonBody\(c\);\s*\n\s*if \((\w+) instanceof Response\) return \1;/g,
    );
    expect(returningCalls ?? []).toHaveLength(10);
  });

  for (const testCase of malformedBodyCases) {
    it(`Malformed JSON returns the shared 400 response for ${testCase.endpoint}`, async () => {
      const { server, assertNoSideEffect } = testCase.setup();
      const res = await req(server, testCase.path, {
        method: testCase.method,
        body: "not-json",
        headers: { "content-type": "text/plain" },
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Invalid JSON body" });
      assertNoSideEffect();
    });
  }

  it("Webhook body parsing keeps its warn and null fallback", async () => {
    const { logger: recordingLogger, warn } = createRecordingLogger();
    const server = new HttpServer(8080, createMockMqtt(true), "", recordingLogger);
    const contexts: Array<{
      method: string;
      headers: Record<string, string>;
      query: Record<string, string>;
      body: unknown;
    }> = [];
    server.registerWebhook("hook", ["POST"], async (context) => {
      contexts.push(context);
    });

    const res = await req(server, "/webhook/hook", {
      method: "POST",
      body: "not-json",
      headers: { "content-type": "application/json" },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    expect(source).toContain("Failed to parse webhook request body");
    expect(warn).toHaveBeenCalledWith({ path: "hook" }, "Failed to parse webhook request body");
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.body).toBeNull();
    expect(contexts[0]?.method).toBe("POST");
  });
});

describe("Single Readiness Response", () => {
  it("Readiness payload is built in one place", () => {
    expect(source.match(/process\.env\.TZ\s*\?\?\s*null/g) ?? []).toHaveLength(1);
    expect(readinessResponseBlock).toMatch(/process\.env\.TZ\s*\?\?\s*null/);
    expect(source.match(/this\.readinessResponse\(c\)/g) ?? []).toHaveLength(2);
    expect(healthRoutesBlock).toContain('app.get("/readyz", (c) => this.readinessResponse(c));');
    expect(statusRoutesBlock).toContain(
      'app.get("/api/status", (c) => this.readinessResponse(c));',
    );
  });

  it("Both probes return the identical payload", async () => {
    const expectedTz = process.env.TZ ?? null;
    const expectedKeys = ["checks", "startedAt", "status", "tz"];
    const readyServer = new HttpServer(8080, createMockMqtt(true), "", logger);
    readyServer.setEngineStarted(true);
    const readyRes = await req(readyServer, "/readyz");
    const statusRes = await req(readyServer, "/api/status");
    expect(readyRes.status).toBe(200);
    expect(statusRes.status).toBe(200);
    const readyBody = await readyRes.json();
    expect(await statusRes.json()).toEqual(readyBody);
    expect(readyBody.status).toBe("ready");
    expect(readyBody.checks).toEqual({ mqtt: true, engine: true });
    expect(readyBody).toHaveProperty("startedAt");
    expect(readyBody.tz).toBe(expectedTz);
    expect(Object.keys(readyBody).sort()).toEqual(expectedKeys);

    const notReadyServer = new HttpServer(8080, createMockMqtt(true), "", logger);
    const notReadyRes = await req(notReadyServer, "/readyz");
    const notReadyStatusRes = await req(notReadyServer, "/api/status");
    expect(notReadyRes.status).toBe(503);
    expect(notReadyStatusRes.status).toBe(503);
    const notReadyBody = await notReadyRes.json();
    expect(await notReadyStatusRes.json()).toEqual(notReadyBody);
    expect(notReadyBody.status).toBe("not ready");
    expect(notReadyBody.checks).toEqual({ mqtt: true, engine: false });
    expect(notReadyBody.startedAt).toBeNull();
    expect(notReadyBody.tz).toBe(expectedTz);
    expect(Object.keys(notReadyBody).sort()).toEqual(expectedKeys);

    const mqttDownServer = new HttpServer(8080, createMockMqtt(false), "", logger);
    mqttDownServer.setEngineStarted(true);
    const mqttDownRes = await req(mqttDownServer, "/readyz");
    const mqttDownStatusRes = await req(mqttDownServer, "/api/status");
    expect(mqttDownRes.status).toBe(503);
    expect(mqttDownStatusRes.status).toBe(503);
    const mqttDownBody = await mqttDownRes.json();
    expect(await mqttDownStatusRes.json()).toEqual(mqttDownBody);
    expect(mqttDownBody.status).toBe("not ready");
    expect(mqttDownBody.checks).toEqual({ mqtt: false, engine: true });
    expect(mqttDownBody.tz).toBe(expectedTz);
    expect(Object.keys(mqttDownBody).sort()).toEqual(expectedKeys);
  });
});

describe("Request-Time Wiring Preserved", () => {
  it("Managers wired after construction take effect", async () => {
    const server = new HttpServer(8080, createMockMqtt(true), "", logger);
    const before = await req(server, "/api/state");
    expect(before.status).toBe(503);

    const state = new StateManager(logger, { persist: false });
    state.set("night_mode", true);
    server.setManagers(state, createAutomationManagerMock().manager, new LogBuffer(100));

    const after = await req(server, "/api/state");
    expect(after.status).toBe(200);
    const body = await after.json();
    expect(body.state.night_mode).toBe(true);
  });

  it("Existing log lines and payloads are unchanged", () => {
    const logCalls = [
      'this.logger.info({ key, value, previous }, "State set via API");',
      'this.logger.info({ key }, "State deleted via API");',
      'this.logger.info({ automation: name, type: body.type }, "Manual trigger via API");',
      'this.logger.debug({ path, methods }, "Webhook route registered");',
      'this.logger.info({ path: webhookPath, method: c.req.method }, "Webhook triggered");',
      'this.logger.error({ err, path: webhookPath }, "Webhook handler error");',
      'this.logger.error({ err, location }, "Weather service request failed");',
      'this.logger.error({ err, qualifiedId }, "Room batch command dispatch failed");',
    ];
    for (const call of logCalls) {
      expect(source).toContain(call);
    }
  });
});

describe("Behavior-Preserving Refactor Constraints", () => {
  it("Public surface is unchanged", () => {
    for (const name of REGISTRAR_NAMES) {
      expect(source).toMatch(
        new RegExp(`private\\s+${name}\\s*\\(\\s*app:\\s*Hono\\s*\\)\\s*:\\s*void`),
      );
    }
    expect(source).toMatch(/^\s*private\s+buildApp\s*\(\s*\)\s*:\s*Hono\s*\{/m);
    expect(source).toMatch(
      /^\s*private\s+async\s+readJsonBody\s*\(\s*c:\s*Context\s*\)\s*:\s*Promise<unknown\s*\|\s*Response>/m,
    );
    expect(source).toMatch(
      /^\s*private\s+readinessResponse\s*\(\s*c:\s*Context\s*\)\s*:\s*Response/m,
    );

    const exportLines = source.match(/^export\s+/gm) ?? [];
    expect(exportLines).toHaveLength(3);
    expect(source).toContain("export class HttpServer");
    expect(source).toContain("export type WebhookHandler");
    expect(source).toContain("export interface WeatherEndpointDefaults");

    expect(indexSource).toContain(
      'export { HttpServer, type WebhookHandler } from "./http/http-server.js";',
    );
    expect(indexSource.match(/\.\/http\/http-server\.js/g) ?? []).toHaveLength(1);
  });

  it("Existing auth coding pattern is retained", () => {
    expect(buildAppBlock).toContain("biome-ignore lint/suspicious/noExplicitAny");
    expect(buildAppBlock).toMatch(
      /biome-ignore lint\/suspicious\/noExplicitAny[^\n]*\n\s*const isAuthorized = \(c: Context<any>\)/,
    );
  });
});
