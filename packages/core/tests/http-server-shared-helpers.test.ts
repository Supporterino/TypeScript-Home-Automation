import { describe, expect, it, mock } from "bun:test";
import { readFileSync } from "node:fs";
import pino from "pino";
import { HttpServer } from "../src/http/http-server.js";
import { LogBuffer } from "../src/logging/log-buffer.js";
import { StateManager } from "../src/state/state-manager.js";

const logger = pino({ level: "silent" });

function createMockMqtt(connected = true) {
  return {
    isConnected: connected,
  } as unknown as import("../src/mqtt/mqtt-service.js").MqttService;
}

function makeServer({ mqttConnected = true, engineStarted = true } = {}) {
  const server = new HttpServer(8080, createMockMqtt(mqttConnected), "", logger);
  const automationManager = {
    listAutomations: mock(() => []),
    getAutomation: mock(() => null),
    setAutomationEnabled: mock(() => true),
  } as unknown as import("../src/automation-manager.js").AutomationManager;
  server.setManagers(
    new StateManager(logger, { persist: false }),
    automationManager,
    new LogBuffer(10),
  );
  if (engineStarted) server.setEngineStarted(true);
  return server;
}

async function req(server: HttpServer, path: string, options: RequestInit = {}) {
  return server.fetch(new Request(`http://localhost${path}`, options));
}

function source(): string {
  return readFileSync(new URL("../src/http/http-server.ts", import.meta.url), "utf8");
}

describe("HttpServer — shared JSON body reader", () => {
  it("Malformed JSON returns the shared 400 response", async () => {
    const server = makeServer();
    const res = await req(server, "/api/automations/test-auto/enabled", {
      method: "PUT",
      body: "not-json",
      headers: { "content-type": "text/plain" },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON body" });
  });

  it("No inline JSON try/catch remains in the server", () => {
    const text = source();
    expect(text.match(/await c\.req\.json\(\)/g)).toHaveLength(2);
    expect(text.match(/"Invalid JSON body"/g)).toHaveLength(1);
    expect(text.match(/await this\.readJsonBody\(c\)/g)).toHaveLength(10);
  });

  it("Webhook body parsing keeps its warn and null fallback", async () => {
    const lines: string[] = [];
    const loggerWithSink = pino(
      { level: "warn" },
      { write: (line: string) => void lines.push(line) },
    );
    const server = new HttpServer(8080, createMockMqtt(), "", loggerWithSink);
    const handler = mock(async (_context: { body: unknown }) => {});
    server.registerWebhook("broken", ["POST"], handler);
    const res = await req(server, "/webhook/broken", {
      method: "POST",
      body: "{not-json",
      headers: { "content-type": "application/json" },
    });
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0]?.[0].body).toBeNull();
    expect(lines.some((line) => line.includes("Failed to parse webhook request body"))).toBe(true);
  });
});

describe("HttpServer — single readiness response", () => {
  it("Both probes return the identical payload", async () => {
    for (const mqttConnected of [true, false]) {
      const server = makeServer({ mqttConnected, engineStarted: true });
      const readyRes = await req(server, "/readyz");
      const statusRes = await req(server, "/api/status");
      const expectedStatus = mqttConnected ? 200 : 503;
      expect(readyRes.status).toBe(expectedStatus);
      expect(statusRes.status).toBe(expectedStatus);
      expect(await readyRes.json()).toEqual(await statusRes.json());
    }
  });

  it("Readiness payload is built in one place", () => {
    const text = source();
    expect(text.match(/process\.env\.TZ \?\? null/g)).toHaveLength(1);
    expect(text).toContain('app.get("/readyz", (c) => this.readinessResponse(c))');
    expect(text).toContain('app.get("/api/status", (c) => this.readinessResponse(c))');
  });
});
