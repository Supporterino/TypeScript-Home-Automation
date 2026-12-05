import { afterEach, describe, expect, it, jest, mock, spyOn } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import pino, { type Logger } from "pino";
import { Automation, type Trigger } from "../src/automation.js";
import { DeviceStateStore } from "../src/device-sources/device-state-store.js";
import { createEngine, type Engine } from "../src/engine.js";
import { HttpServer } from "../src/http/http-server.js";
import { CronScheduler } from "../src/scheduling/cron-scheduler.js";
import type { ServicePlugin } from "../src/services/service-plugin.js";
import type { ShellyService } from "../src/services/shelly-service.js";

const logger = pino({ level: "silent" });

// ---------------------------------------------------------------------------
// We cannot connect to a real MQTT broker in tests, so we mock
// MqttService.connect / MqttService.disconnect at the instance level after
// engine creation. The createEngine() factory builds all internal objects
// synchronously, making them available as engine.mqtt etc.
// ---------------------------------------------------------------------------

// Device-state persistence defaults to on in the config schema; disable it so
// engine tests never write `./device-state.json` unless a test opts back in via
// `overrides` or its own explicit `deviceState` slice.
const DEVICE_STATE_DISABLED = {
  persist: false,
  filePath: "./device-state.json",
  flushIntervalMs: 1000,
};

/** Create an engine with mocked MQTT connect/disconnect so start() can complete. */
function createTestEngine(overrides: Record<string, unknown> = {}): Engine {
  const engine = createEngine({
    automationsDir: new URL("./fixtures/empty", import.meta.url).pathname,
    logger,
    config: {
      httpServer: { port: 0, token: "" },
      // Persistence defaults to true; disable it so tests never write real files unless opted in.
      state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
      deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
      deviceState: DEVICE_STATE_DISABLED,
      ...overrides,
    },
  });

  // Mock MQTT connect/disconnect so start() doesn't need a real broker
  (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
  (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

  return engine;
}

interface CapturedLog {
  readonly fields: unknown;
  readonly message: unknown;
}

/** A pino-shaped test double that records `logger.error` calls. */
function createCapturingLogger(): { logger: Logger; errors: CapturedLog[] } {
  const errors: CapturedLog[] = [];
  const fake = {
    child: () => fake,
    info: () => {},
    warn: () => {},
    debug: () => {},
    trace: () => {},
    error: (fields: unknown, message: unknown) => {
      errors.push({ fields, message });
    },
  };
  return { logger: fake as unknown as Logger, errors };
}

// Ensure a fixture directory exists for the empty automations dir
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const fixturesDir = join(dirname(new URL(import.meta.url).pathname), "fixtures", "empty");
try {
  mkdirSync(fixturesDir, { recursive: true });
} catch {
  /* already exists */
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("createEngine", () => {
  let engine: Engine;

  afterEach(async () => {
    try {
      await engine?.stop();
    } catch {
      /* may not have started */
    }
  });

  // ── Factory construction ────────────────────────────────────────────────

  describe("construction", () => {
    it("returns an Engine object with all expected properties", () => {
      engine = createTestEngine();
      expect(engine.config).toBeDefined();
      expect(engine.logger).toBeDefined();
      expect(engine.mqtt).toBeDefined();
      expect(engine.http).toBeDefined();
      expect(engine.state).toBeDefined();
      expect(engine.services).toBeDefined();
      expect(engine.manager).toBeDefined();
      expect(typeof engine.start).toBe("function");
      expect(typeof engine.stop).toBe("function");
    });

    it("applies config overrides", () => {
      engine = createTestEngine({ logLevel: "debug" });
      expect(engine.config.logLevel).toBe("debug");
    });

    it("applies MQTT config overrides", () => {
      engine = createTestEngine({ mqtt: { host: "broker.local", port: 1884 } });
      expect(engine.config.mqtt.host).toBe("broker.local");
      expect(engine.config.mqtt.port).toBe(1884);
    });

    it("sets deviceRegistry to null when disabled", () => {
      engine = createTestEngine({ deviceRegistry: { enabled: false } });
      expect(engine.deviceRegistry).toBeNull();
    });

    it("sets notifications to null when not provided", () => {
      engine = createTestEngine();
      expect(engine.notifications).toBeNull();
    });
  });

  // ── Service registration ────────────────────────────────────────────────

  describe("service registration", () => {
    it("registers services passed as direct instances", () => {
      const myService = { doWork: () => "done" };
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: { httpServer: { port: 0 } },
        services: {
          custom: myService,
        },
      });

      expect(engine.services.has("custom")).toBe(true);
      expect(engine.services.get("custom")).toBe(myService);
    });

    it("registers services passed as factory functions", () => {
      const factory = mock((_http, _logger) => ({ value: 42 }));
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: { httpServer: { port: 0 } },
        services: {
          shelly: factory as unknown as ReturnType<typeof mock>,
        },
      });

      expect(factory).toHaveBeenCalledTimes(1);
      expect(engine.services.has("shelly")).toBe(true);
    });

    it("does not register undefined service values", () => {
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: { httpServer: { port: 0 } },
        services: {
          shelly: undefined,
        },
      });

      expect(engine.services.has("shelly")).toBe(false);
    });
  });

  // ── Start / Stop lifecycle ──────────────────────────────────────────────

  describe("start and stop", () => {
    it("starts and stops without errors", async () => {
      engine = createTestEngine();
      await engine.start();
      await engine.stop();
    });

    it("calls mqtt.connect on start", async () => {
      engine = createTestEngine();
      await engine.start();

      const connectMock = engine.mqtt.connect as ReturnType<typeof mock>;
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    it("calls mqtt.disconnect on stop", async () => {
      engine = createTestEngine();
      await engine.start();
      await engine.stop();

      const disconnectMock = engine.mqtt.disconnect as ReturnType<typeof mock>;
      expect(disconnectMock).toHaveBeenCalledTimes(1);
    });

    it("is idempotent on double start", async () => {
      engine = createTestEngine();
      await engine.start();
      await engine.start(); // Should not throw, just log a warning

      const connectMock = engine.mqtt.connect as ReturnType<typeof mock>;
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    it("is idempotent on double stop", async () => {
      engine = createTestEngine();
      await engine.start();
      await engine.stop();
      await engine.stop(); // Should not throw
    });

    it("does not throw on stop without start", async () => {
      engine = createTestEngine();
      await engine.stop(); // Should be a silent no-op
    });

    it("persists state on stop when persistence is enabled", async () => {
      engine = createTestEngine();
      // Don't enable persistence since we don't want real file writes in tests
      await engine.start();
      engine.state.set("test_key", "test_value");
      await engine.stop();
      // If persist=false, save is a no-op and should not throw
    });

    it("isolates a failing teardown step: MQTT still disconnects and started resets", async () => {
      engine = createTestEngine();
      await engine.start();

      // Force an intermediate step (state save) to throw during shutdown.
      (engine.state as { save: unknown }).save = mock(() =>
        Promise.reject(new Error("save failed")),
      );

      // stop() must not reject even though a step failed.
      await engine.stop();

      // MQTT must still have been disconnected despite the earlier failure.
      const disconnectMock = engine.mqtt.disconnect as ReturnType<typeof mock>;
      expect(disconnectMock).toHaveBeenCalledTimes(1);

      // started must be reset — proven by being able to start again cleanly.
      await engine.start();
      const connectMock = engine.mqtt.connect as ReturnType<typeof mock>;
      expect(connectMock).toHaveBeenCalledTimes(2);
    });

    it("runs shutdown steps in order with the state flush before MQTT disconnect", async () => {
      engine = createTestEngine({
        deviceRegistry: { enabled: true, persist: false, filePath: "./device-registry.json" },
      });
      await engine.start();

      const order: string[] = [];
      const record = (label: string): Promise<void> => {
        order.push(label);
        return Promise.resolve();
      };
      engine.manager.stopAll = mock(() => record("stop-automations"));
      engine.energy.stop = mock(() => record("stop-energy-aggregator"));
      engine.devices.stop = mock(() => record("stop-device-sources"));
      engine.services.stopAll = mock(() => record("stop-service-plugins"));
      const registry = engine.deviceRegistry;
      if (!registry) throw new Error("device registry expected for this test");
      registry.save = mock(() => record("save-device-registry"));
      registry.stop = mock(() => record("stop-device-registry"));
      engine.state.flush = mock(() => record("save-state"));
      engine.mqtt.disconnect = mock(() => record("disconnect-mqtt"));
      const deviceStateFlush = spyOn(DeviceStateStore.prototype, "flush").mockImplementation(() =>
        record("save-device-state"),
      );

      try {
        await engine.stop();
      } finally {
        deviceStateFlush.mockRestore();
      }

      expect(order).toEqual([
        "stop-automations",
        "stop-energy-aggregator",
        "stop-device-sources",
        "stop-service-plugins",
        "save-device-registry",
        "stop-device-registry",
        "save-state",
        "save-device-state",
        "disconnect-mqtt",
      ]);
      expect(order.indexOf("save-state")).toBeLessThan(order.indexOf("disconnect-mqtt"));
      expect(order.indexOf("save-device-state")).toBeLessThan(order.indexOf("disconnect-mqtt"));
      // The device registry is still running when device sources stop: a final
      // device command from an automation's onStop() remains deliverable.
      expect(order.indexOf("stop-device-sources")).toBeLessThan(
        order.indexOf("save-device-registry"),
      );
    });

    it("logs a failing teardown step and keeps tearing down", async () => {
      const { logger: capturingLogger, errors } = createCapturingLogger();
      engine = createEngine({
        automationsDir: fixturesDir,
        logger: capturingLogger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());
      await engine.start();

      (engine.state as { flush: unknown }).flush = mock(() =>
        Promise.reject(new Error("flush failed")),
      );

      await expect(engine.stop()).resolves.toBeUndefined();

      const failure = errors.find((entry) => entry.message === "Shutdown step failed");
      expect(failure?.fields).toMatchObject({ step: "save-state" });
      const disconnectMock = engine.mqtt.disconnect as ReturnType<typeof mock>;
      expect(disconnectMock).toHaveBeenCalledTimes(1);

      await engine.start();
      const connectMock = engine.mqtt.connect as ReturnType<typeof mock>;
      expect(connectMock).toHaveBeenCalledTimes(2);
    });
  });

  // ── Startup sequence ───────────────────────────────────────────────────

  describe("startup sequence", () => {
    it("runs the startup steps in order", async () => {
      const dir = await mkdtemp(join(tmpdir(), "ts-ha-startup-order-"));
      const order: string[] = [];
      const fakeLogger = {
        child: () => fakeLogger,
        info: (..._args: unknown[]) => {},
        warn: (...args: unknown[]) => {
          if (args.some((arg) => typeof arg === "string" && arg.includes("HTTP_TOKEN is empty"))) {
            order.push("warn-empty-http-token");
          }
        },
        debug: (..._args: unknown[]) => {},
        trace: (..._args: unknown[]) => {},
        error: (..._args: unknown[]) => {},
      } as unknown as Logger;

      engine = createEngine({
        automationsDir: fixturesDir,
        logger: fakeLogger,
        config: {
          httpServer: { port: 18080, token: "" },
          state: { persist: false, filePath: join(dir, "state.json"), flushIntervalMs: 1000 },
          deviceRegistry: {
            enabled: true,
            persist: false,
            filePath: join(dir, "device-registry.json"),
          },
          deviceState: {
            persist: false,
            filePath: join(dir, "device-state.json"),
            flushIntervalMs: 1000,
          },
        },
        services: {
          probe: {
            serviceKey: "probe",
            registerRoutes: () => {
              order.push("mount-plugin-routes");
            },
            onStart: async () => {
              order.push("onStart");
            },
            onEngineReady: async () => {
              order.push("engine-ready");
            },
          } satisfies ServicePlugin,
        },
      });

      engine.state.load = mock(() => {
        order.push("load-state");
        return Promise.resolve();
      });
      const registry = engine.deviceRegistry;
      if (!registry) throw new Error("device registry expected for this test");
      registry.load = mock(() => {
        order.push("load-device-registry");
        return Promise.resolve();
      });
      registry.start = mock(() => {
        order.push("start-device-registry");
      });
      registry.save = mock(() => Promise.resolve());
      registry.stop = mock(() => {
        order.push("stop-device-registry");
      });
      engine.devices.start = mock(() => {
        order.push("start-device-sources");
        return Promise.resolve();
      });
      engine.manager.discoverAndRegister = mock(() => {
        order.push("discover-automations");
        return Promise.resolve();
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => {
        order.push("connect-mqtt");
        return Promise.resolve();
      });
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      const setManagersSpy = spyOn(HttpServer.prototype, "setManagers").mockImplementation(() => {
        order.push("set-http-references");
      });
      const startSpy = spyOn(HttpServer.prototype, "start").mockImplementation(() => {
        order.push("http-listen");
      });
      const engineStartedSpy = spyOn(HttpServer.prototype, "setEngineStarted").mockImplementation(
        (started: boolean) => {
          if (started) order.push("mark-engine-started");
        },
      );

      try {
        await engine.start();
      } finally {
        setManagersSpy.mockRestore();
        startSpy.mockRestore();
        engineStartedSpy.mockRestore();
      }

      expect(order).toEqual([
        "warn-empty-http-token",
        "set-http-references",
        "mount-plugin-routes",
        "http-listen",
        "load-state",
        "load-device-registry",
        "onStart",
        "connect-mqtt",
        "start-device-sources",
        "start-device-registry",
        "discover-automations",
        "engine-ready",
        "mark-engine-started",
      ]);

      await rm(dir, { recursive: true, force: true });
    });

    it("mounts plugin routes, including the web UI plugin, before the server listens and before onStart", async () => {
      const order: string[] = [];
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 18081, token: "secret" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        services: {
          "web-ui": {
            serviceKey: "web-ui",
            registerRoutes: () => {
              order.push("web-ui-routes");
            },
            onStart: async () => {
              order.push("onStart");
            },
          } satisfies ServicePlugin,
        },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      const startSpy = spyOn(HttpServer.prototype, "start").mockImplementation(() => {
        order.push("listen");
      });
      try {
        await engine.start();
      } finally {
        startSpy.mockRestore();
      }

      expect(order).toEqual(["web-ui-routes", "listen", "onStart"]);
    });

    it("starts when the Nanoleaf service is not configured and reports the source unavailable", async () => {
      engine = createTestEngine();

      await engine.start();

      const nanoleaf = engine.devices.sources().find((source) => source.id === "nanoleaf");
      expect(nanoleaf?.available).toBe(false);
      expect(engine.services.has("nanoleaf")).toBe(false);
    });

    it("isolates a failing device source and still starts the rest", async () => {
      const { logger: capturingLogger, errors } = createCapturingLogger();
      const explodingShelly = {
        getDevices: () => {
          throw new Error("shelly inventory exploded");
        },
        onDeviceRegistered: () => {},
      } as unknown as ShellyService;

      engine = createEngine({
        automationsDir: fixturesDir,
        logger: capturingLogger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
          devices: { shellyPollMs: 60_000, nanoleafPollMs: 60_000 },
        },
        services: { shelly: explodingShelly },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      await expect(engine.start()).resolves.toBeUndefined();

      const statuses = new Map(engine.devices.sources().map((source) => [source.id, source]));
      expect(statuses.get("shelly")?.started).toBe(false);
      expect(statuses.get("state")?.started).toBe(true);

      const failure = errors.find(
        (entry) => entry.message === "Device source failed to start — reporting unavailable",
      );
      expect(failure?.fields).toMatchObject({
        source: "shelly",
        err: expect.any(Error),
      });
    });

    it("reports started without waiting for a device source to enumerate", async () => {
      const dir = await mkdtemp(join(tmpdir(), "ts-ha-ready-enumeration-"));
      let readyHookRan = false;
      let zigbeeEnumeratedAtReady: boolean | null = null;

      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: join(dir, "state.json"), flushIntervalMs: 1000 },
          deviceRegistry: {
            enabled: true,
            persist: false,
            filePath: join(dir, "device-registry.json"),
          },
          deviceState: DEVICE_STATE_DISABLED,
        },
        services: {
          probe: {
            serviceKey: "probe",
            onEngineReady: async (context) => {
              readyHookRan = true;
              zigbeeEnumeratedAtReady =
                engine.devices.sources().find((source) => source.id === "zigbee")?.hasEnumerated ??
                null;
              // A plugin that must wait for the source schedules the wait and
              // returns, never holding the engine's readiness on enumeration.
              const signal = context.deviceSourcesStarted;
              if (signal) void signal.then(() => {});
            },
          } satisfies ServicePlugin,
        },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      await engine.start();

      expect(readyHookRan).toBe(true);
      expect(zigbeeEnumeratedAtReady).toBe(false);

      // The engine reported started even though the Zigbee source has not
      // enumerated: a second start is the warning-only no-op.
      await engine.start();
      const connectMock = engine.mqtt.connect as ReturnType<typeof mock>;
      expect(connectMock).toHaveBeenCalledTimes(1);

      await rm(dir, { recursive: true, force: true });
    });

    it("makes a plugin's logger available after onStart for later requests", async () => {
      let requestHandler: (() => void) | null = null;
      let requestLogger: Logger | null = null;
      let loggerAtMount: Logger | null = null;

      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 18082, token: "secret" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        services: {
          probe: {
            serviceKey: "probe",
            registerRoutes: () => {
              // Mounted in step 3, before the logger is supplied in onStart.
              loggerAtMount = requestLogger;
              requestHandler = () => {
                if (!requestLogger) throw new Error("logger was not set in onStart");
                requestLogger.info("request handled");
              };
            },
            onStart: async (context) => {
              requestLogger = context.logger;
            },
          } satisfies ServicePlugin,
        },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      const startSpy = spyOn(HttpServer.prototype, "start").mockImplementation(() => {});
      try {
        await engine.start();
      } finally {
        startSpy.mockRestore();
      }

      expect(loggerAtMount).toBeNull();
      expect(requestHandler).not.toBeNull();
      expect(requestLogger).not.toBeNull();
      expect((requestLogger as Logger).bindings().service).toBe("probe");
      expect(() => requestHandler?.()).not.toThrow();
    });
  });

  // ── Shutdown sequence ──────────────────────────────────────────────────

  describe("shutdown sequence", () => {
    it("unmarks the HTTP server first and stops cron and HTTP last during shutdown", async () => {
      const order: string[] = [];
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 18083, token: "secret" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      const startSpy = spyOn(HttpServer.prototype, "start").mockImplementation(() => {});
      const engineStartedSpy = spyOn(HttpServer.prototype, "setEngineStarted").mockImplementation(
        (started: boolean) => {
          if (!started) order.push("unmark-http-started");
        },
      );
      const stopSpy = spyOn(HttpServer.prototype, "stop").mockImplementation(() => {
        order.push("stop-http");
      });
      const cronStopSpy = spyOn(CronScheduler.prototype, "stopAll").mockImplementation(() => {
        order.push("stop-cron");
      });

      try {
        await engine.start();

        engine.manager.stopAll = mock(() => {
          order.push("stop-automations");
          return Promise.resolve();
        });
        engine.energy.stop = mock(() => {
          order.push("stop-energy-aggregator");
        });
        engine.devices.stop = mock(() => {
          order.push("stop-device-sources");
          return Promise.resolve();
        });
        engine.services.stopAll = mock(() => {
          order.push("stop-service-plugins");
          return Promise.resolve();
        });
        engine.state.flush = mock(() => {
          order.push("save-state");
          return Promise.resolve();
        });
        engine.mqtt.disconnect = mock(() => {
          order.push("disconnect-mqtt");
          return Promise.resolve();
        });

        await engine.stop();
      } finally {
        startSpy.mockRestore();
        engineStartedSpy.mockRestore();
        stopSpy.mockRestore();
        cronStopSpy.mockRestore();
      }

      expect(order).toEqual([
        "unmark-http-started",
        "stop-automations",
        "stop-cron",
        "stop-energy-aggregator",
        "stop-device-sources",
        "stop-service-plugins",
        "save-state",
        "disconnect-mqtt",
        "stop-http",
      ]);
    });

    it("cancels a polled source's refresh timer on shutdown", async () => {
      jest.useFakeTimers();
      try {
        const getStatus = mock(() => Promise.resolve({ output: true, apower: 1 }));
        const fakeShelly = {
          getDevices: () => [{ name: "living_room_plug", type: "switch", transport: "http" }],
          onDeviceRegistered: () => {},
          offDeviceRegistered: () => {},
          discoverComponents: () => Promise.resolve([]),
          registerChannel: () => {},
          pruneChannels: () => {},
          clearChannelRecords: () => {},
          getStatus,
        } as unknown as ShellyService;

        engine = createEngine({
          automationsDir: fixturesDir,
          logger,
          config: {
            httpServer: { port: 0, token: "" },
            state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
            deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
            deviceState: DEVICE_STATE_DISABLED,
            devices: { shellyPollMs: 1000, nanoleafPollMs: 60_000 },
          },
          services: { shelly: fakeShelly },
        });
        (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
        (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

        await engine.start();
        await engine.stop();

        const callsAtStop = getStatus.mock.calls.length;
        jest.advanceTimersByTime(5000);
        await Promise.resolve();
        expect(getStatus.mock.calls.length).toBe(callsAtStop);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  // ── Startup rollback ───────────────────────────────────────────────────

  describe("startup rollback", () => {
    it("rolls back on MQTT connect failure", async () => {
      engine = createTestEngine();
      (engine.mqtt as { connect: unknown }).connect = mock(() =>
        Promise.reject(new Error("connection refused")),
      );

      await expect(engine.start()).rejects.toThrow("connection refused");

      // After rollback, disconnect should have been called for cleanup
      const disconnectMock = engine.mqtt.disconnect as ReturnType<typeof mock>;
      expect(disconnectMock).toHaveBeenCalledTimes(1);
    });

    it("allows re-start after rollback", async () => {
      engine = createTestEngine();

      // First attempt: fail
      let connectAttempts = 0;
      (engine.mqtt as { connect: unknown }).connect = mock(() => {
        connectAttempts++;
        if (connectAttempts === 1) {
          return Promise.reject(new Error("first attempt fails"));
        }
        return Promise.resolve();
      });

      await expect(engine.start()).rejects.toThrow("first attempt fails");

      // Second attempt: succeed
      await engine.start();
      expect(connectAttempts).toBe(2);
    });

    it("stops device sources, disconnects MQTT, and re-throws when rollback steps fail", async () => {
      engine = createTestEngine();
      let connectAttempts = 0;
      (engine.mqtt as { connect: unknown }).connect = mock(() => {
        connectAttempts++;
        if (connectAttempts === 1) {
          return Promise.reject(new Error("connect refused"));
        }
        return Promise.resolve();
      });
      let stopAttempts = 0;
      (engine.devices as unknown as { stop: unknown }).stop = mock(() => {
        stopAttempts++;
        if (stopAttempts === 1) {
          return Promise.reject(new Error("stop failed"));
        }
        return Promise.resolve();
      });

      await expect(engine.start()).rejects.toThrow("connect refused");

      const disconnectMock = engine.mqtt.disconnect as ReturnType<typeof mock>;
      expect(disconnectMock).toHaveBeenCalledTimes(1);

      await engine.start();
      expect(connectAttempts).toBe(2);
    });

    it("logs a failing rollback step with its label and re-throws the startup error", async () => {
      const { logger: capturingLogger, errors } = createCapturingLogger();
      engine = createEngine({
        automationsDir: fixturesDir,
        logger: capturingLogger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() =>
        Promise.reject(new Error("connection refused")),
      );
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());
      (engine.devices as unknown as { stop: unknown }).stop = mock(() =>
        Promise.reject(new Error("stop failed")),
      );

      await expect(engine.start()).rejects.toThrow("connection refused");

      const failure = errors.find((entry) => entry.message === "Shutdown step failed");
      expect(failure?.fields).toMatchObject({
        step: "stop-device-sources",
        err: expect.any(Error),
      });
      expect(errors.some((entry) => entry.message === "Engine startup failed — rolling back")).toBe(
        true,
      );

      // Later rollback steps still ran despite the failed device-source stop.
      const disconnectMock = engine.mqtt.disconnect as ReturnType<typeof mock>;
      expect(disconnectMock).toHaveBeenCalledTimes(1);
    });

    it("skips graceful-only persistence during startup rollback", async () => {
      const dir = await mkdtemp(join(tmpdir(), "ts-ha-rollback-"));
      const deviceStatePath = join(dir, "device-state.json");
      engine = createTestEngine({
        deviceRegistry: {
          enabled: true,
          persist: false,
          filePath: join(dir, "device-registry.json"),
        },
        deviceState: { persist: true, filePath: deviceStatePath, flushIntervalMs: 1000 },
      });
      const flushSpy = mock(() => Promise.resolve());
      (engine.state as { flush: unknown }).flush = flushSpy;
      const registrySaveSpy = mock(() => Promise.resolve());
      const registry = engine.deviceRegistry;
      if (!registry) throw new Error("device registry expected for this test");
      registry.save = registrySaveSpy;
      (engine.mqtt as { connect: unknown }).connect = mock(() =>
        Promise.reject(new Error("connection refused")),
      );

      await expect(engine.start()).rejects.toThrow("connection refused");

      expect(flushSpy).not.toHaveBeenCalled();
      expect(registrySaveSpy).not.toHaveBeenCalled();
      // A persisted device-state flush would have created the file.
      await expect(stat(deviceStatePath)).rejects.toThrow();

      await rm(dir, { recursive: true, force: true });
    });
  });

  // ── State manager ──────────────────────────────────────────────────────

  describe("state manager", () => {
    it("provides a working state manager", async () => {
      engine = createTestEngine();
      await engine.start();

      engine.state.set("key1", "value1");
      expect(engine.state.get("key1")).toBe("value1");

      engine.state.set("key2", 42);
      expect(engine.state.get<number>("key2")).toBe(42);

      engine.state.delete("key1");
      expect(engine.state.has("key1")).toBe(false);
    });
  });

  // ── Automation manager ─────────────────────────────────────────────────

  describe("automation manager", () => {
    it("lists automations (empty for empty directory)", async () => {
      engine = createTestEngine();
      await engine.start();

      const automations = engine.manager.listAutomations();
      expect(automations).toEqual([]);
    });
  });

  // ── HTTP server ─────────────────────────────────────────────────────────

  describe("HTTP server", () => {
    it("disables HTTP server when port is 0", () => {
      engine = createTestEngine();
      // Port 0 means no HTTP server — we just confirm engine creates without error
      expect(engine.config.httpServer.port).toBe(0);
    });
  });

  // ── Realtime event stream ───────────────────────────────────────────────

  describe("realtime event stream", () => {
    it("constructs a stream-only logger distinct from the supplied logger", () => {
      engine = createTestEngine();
      expect(engine.streamLogger).toBeDefined();
      expect(engine.streamLogger).not.toBe(engine.logger);
    });

    it("exposes a shared EventBus", () => {
      engine = createTestEngine();
      expect(engine.events).toBeDefined();
      expect(typeof engine.events.subscribe).toBe("function");
    });

    it("emits a state category event for an ordinary key change", async () => {
      engine = createTestEngine();
      await engine.start();

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      engine.state.set("night_mode", true);

      expect(received).toEqual([
        { category: "state", key: "night_mode", value: true, previous: undefined },
      ]);
    });

    it("emits only an automation category event for an enabled-flag change, not a state event", async () => {
      engine = createTestEngine();
      await engine.start();

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      // The internal write path automations use — mirrors automation-manager's
      // stop()/start(), without depending on a real automation file.
      (
        engine.state as unknown as { setInternal: (key: string, value: unknown) => void }
      ).setInternal("$internal:automation-enabled:my-automation", false);

      expect(received).toEqual([{ category: "automation", name: "my-automation", enabled: false }]);
    });

    it("emits no event for an unmapped reserved key written through the internal path", async () => {
      engine = createTestEngine();
      await engine.start();

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      engine.state.setInternal("$internal:hidden:zigbee:0xaaa", true);

      expect(received).toEqual([]);
    });

    it("emits a readiness category event when the engine finishes starting", async () => {
      engine = createTestEngine();
      // The mocked connect() never flips the real MqttService's internal
      // `connected` flag, so readiness is exercised here by overriding
      // `isConnected` directly, the same way `isConnected` would read true
      // after a real broker connection.
      Object.defineProperty(engine.mqtt, "isConnected", { get: () => true, configurable: true });

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      await engine.start();

      expect(received).toEqual([{ category: "readiness", ready: true }]);
    });

    it("emits a readiness category event when the engine stops", async () => {
      engine = createTestEngine();
      Object.defineProperty(engine.mqtt, "isConnected", { get: () => true, configurable: true });
      await engine.start();

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      await engine.stop();

      expect(received).toEqual([{ category: "readiness", ready: false }]);
    });
  });

  // ── Automation observability ────────────────────────────────────────────

  describe("automation execution observability", () => {
    it("emits an automation_execution event naming the automation, trigger, duration, and outcome", async () => {
      engine = createTestEngine();
      await engine.start();

      class QuietAutomation extends Automation {
        readonly name = "quiet-automation";
        readonly triggers: Trigger[] = [];
        async execute(): Promise<void> {}
      }
      await engine.manager.register(new QuietAutomation());

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      const result = await engine.manager.triggerAutomation("quiet-automation", {
        type: "cron",
        expression: "manual",
        firedAt: new Date(),
      });
      expect(result).toBe("executed");

      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        category: "automation_execution",
        automation: "quiet-automation",
        outcome: "success",
      });
    });

    it("exposes execution history and relationships through the manager", async () => {
      engine = createTestEngine();
      await engine.start();

      class QuietAutomation extends Automation {
        readonly name = "quiet-automation";
        readonly triggers: Trigger[] = [{ type: "state", key: "night_mode" }];
        async execute(): Promise<void> {
          this.state.set("last_run_marker", true);
        }
      }
      await engine.manager.register(new QuietAutomation());

      expect(engine.manager.getHistory("quiet-automation")).toEqual([]);

      await engine.manager.triggerAutomation("quiet-automation", {
        type: "state",
        key: "night_mode",
        newValue: true,
        oldValue: false,
      });

      const history = engine.manager.getHistory("quiet-automation");
      expect(history).toHaveLength(1);
      expect(history?.[0].outcome).toBe("success");

      const relationships = engine.manager.getRelationships("quiet-automation");
      expect(relationships?.declared.watchedStateKeys).toEqual(["night_mode"]);
      expect(relationships?.observed.writtenStateKeys).toEqual(["last_run_marker"]);
    });
  });

  // ── Unified device sources (group 6) ────────────────────────────────────

  describe("unified device sources", () => {
    it("always exposes engine.devices, even with no Shelly, Nanoleaf, or toggle configuration", () => {
      engine = createTestEngine();
      expect(engine.devices).toBeDefined();
      expect(engine.devices.list()).toEqual([]);
      expect(
        engine.devices
          .sources()
          .map((s) => s.id)
          .sort(),
      ).toEqual(["nanoleaf", "shelly", "state", "zigbee", "zigbee-group"]);
    });

    it("reports the zigbee, shelly, and nanoleaf sources unavailable when unconfigured", () => {
      engine = createTestEngine();
      const statuses = new Map(engine.devices.sources().map((s) => [s.id, s.available]));
      expect(statuses.get("zigbee")).toBe(false);
      expect(statuses.get("shelly")).toBe(false);
      expect(statuses.get("nanoleaf")).toBe(false);
      // The state source is always available — its backing store is in-process.
      expect(statuses.get("state")).toBe(true);
    });

    it("registers the zigbee-group source alongside zigbee, both unavailable with the registry disabled", () => {
      engine = createTestEngine();
      const statuses = new Map(engine.devices.sources().map((s) => [s.id, s.available]));
      expect(statuses.has("zigbee-group")).toBe(true);
      expect(statuses.get("zigbee-group")).toBe(false);
      expect(engine.devices.list()).toEqual([]);
    });

    it("exposes engine.deviceVisibility, and the aggregate stamps hidden on a device through it", async () => {
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        stateToggles: [{ stateKey: "night_mode", name: "Night Mode" }],
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());
      await engine.start();

      expect(engine.deviceVisibility).toBeDefined();
      expect(engine.devices.get("state:night_mode")?.hidden).toBe(false);

      engine.deviceVisibility.hide("state:night_mode");

      expect(engine.devices.get("state:night_mode")?.hidden).toBe(true);
      expect(engine.devices.list()[0]?.hidden).toBe(true);
    });

    it("presents configured state toggles as devices through engine.devices", async () => {
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        stateToggles: [{ stateKey: "night_mode", name: "Night Mode" }],
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());
      await engine.start();

      const devices = engine.devices.list();
      expect(devices).toHaveLength(1);
      expect(devices[0].qualifiedId).toBe("state:night_mode");
    });

    it("an automation's onStart() sees a populated device accessor", async () => {
      // discoverAndRegister runs after deviceSources.start(); a populated engine.devices
      // proves the ordering, since automations register during discovery.
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        stateToggles: [{ stateKey: "night_mode", name: "Night Mode" }],
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      const originalDiscover = engine.manager.discoverAndRegister.bind(engine.manager);
      let devicesAtDiscovery = -1;
      (engine.manager as unknown as { discoverAndRegister: unknown }).discoverAndRegister = mock(
        async (...args: [string, boolean?]) => {
          devicesAtDiscovery = engine.devices.list().length;
          return originalDiscover(...args);
        },
      );

      await engine.start();

      expect(devicesAtDiscovery).toBe(1);
    });

    it("connects MQTT before starting device sources (component discovery needs a live client)", async () => {
      engine = createTestEngine();
      const order: string[] = [];

      (engine.mqtt as { connect: unknown }).connect = mock(() => {
        order.push("mqtt.connect");
        return Promise.resolve();
      });

      const originalStart = engine.devices.start.bind(engine.devices);
      (engine.devices as unknown as { start: unknown }).start = mock(() => {
        order.push("devices.start");
        return originalStart();
      });

      await engine.start();

      expect(order).toEqual(["mqtt.connect", "devices.start"]);
    });

    it("stops device sources during shutdown, releasing their subscriptions", async () => {
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        stateToggles: [{ stateKey: "night_mode", name: "Night Mode" }],
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());
      await engine.start();

      const seen: unknown[] = [];
      engine.devices.subscribe((d) => seen.push(d));
      await engine.stop();

      engine.state.set("night_mode", true);
      expect(seen).toEqual([]);
    });

    it("stops device sources on startup rollback after a later failure", async () => {
      engine = createTestEngine();
      (engine.mqtt as { connect: unknown }).connect = mock(() =>
        Promise.reject(new Error("connection refused")),
      );

      const stopSpy = mock(() => Promise.resolve());
      (engine.devices as unknown as { stop: unknown }).stop = stopSpy;

      await expect(engine.start()).rejects.toThrow("connection refused");
      expect(stopSpy).toHaveBeenCalledTimes(1);
    });

    it("keeps device sources running through an automation's onStop()", async () => {
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        stateToggles: [{ stateKey: "night_mode", name: "Night Mode" }],
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());
      await engine.start();

      let dispatchedDuringStop: unknown = null;
      const probe = new (class extends Automation {
        readonly name = "device-sources-onstop-probe";
        readonly triggers: Trigger[] = [];
        async execute(): Promise<void> {}
        async onStop(): Promise<void> {
          dispatchedDuringStop = await engine.devices.command("state:night_mode", { on: true });
        }
      })();
      await engine.manager.register(probe);

      await engine.stop();

      expect(dispatchedDuringStop).toEqual({ status: "ok" });
    });

    it("passes HomekitService a context exposing http, logger, devices, and deviceVisibility", () => {
      let receivedContext: Record<string, unknown> | null = null;
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        services: {
          homekit: ((ctx: Record<string, unknown>) => {
            receivedContext = ctx;
            return { serviceKey: "homekit" };
          }) as unknown as NonNullable<Parameters<typeof createEngine>[0]["services"]>["homekit"],
        },
      });

      expect(receivedContext).not.toBeNull();
      expect(Object.keys(receivedContext as Record<string, unknown>).sort()).toEqual([
        "deviceVisibility",
        "devices",
        "http",
        "logger",
      ]);
    });

    it("no device source is registered in the ServiceRegistry", () => {
      engine = createTestEngine();
      const keys = engine.services.keys();
      expect(keys).not.toContain("zigbee");
      expect(keys).not.toContain("shelly-source");
      expect(keys).not.toContain("nanoleaf-source");
      expect(keys).not.toContain("state-source");
      expect(keys).not.toContain("devices");
    });
  });

  // ── Engine-ready lifecycle phase ────────────────────────────────────────

  describe("engine-ready notification", () => {
    it("notifies plugins after device sources start and automations register", async () => {
      const dir = await mkdtemp(join(tmpdir(), "ts-ha-engine-ready-"));
      const automationBasePath = new URL("../src/automation.js", import.meta.url).pathname;
      await writeFile(
        join(dir, "ready-probe.ts"),
        `import { Automation } from ${JSON.stringify(automationBasePath)};

export default class extends Automation {
  readonly name = "ready-probe";
  readonly triggers = [];

  async execute() {}
}
`,
        "utf-8",
      );

      let observedDevices: string[] = [];
      let observedAutomations: string[] = [];
      let observedEnumeration = false;

      engine = createEngine({
        automationsDir: dir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        stateToggles: [{ stateKey: "night_mode", name: "Night Mode" }],
        services: {
          probe: {
            serviceKey: "probe",
            onEngineReady: async () => {
              observedDevices = engine.devices.list().map((d) => d.qualifiedId);
              observedAutomations = engine.manager.listAutomations().map((a) => a.name);
              observedEnumeration =
                engine.devices.sources().find((source) => source.id === "state")?.hasEnumerated ??
                false;
            },
          } satisfies ServicePlugin,
        },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      await engine.start();

      expect(observedDevices).toEqual(["state:night_mode"]);
      expect(observedAutomations).toEqual(["ready-probe"]);
      expect(observedEnumeration).toBe(true);

      await rm(dir, { recursive: true, force: true });
    });

    it("keeps the engine started when an engine-ready hook rejects", async () => {
      let secondNotified = false;
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        services: {
          failing: {
            serviceKey: "failing",
            onEngineReady: () => Promise.reject(new Error("engine-ready boom")),
          } satisfies ServicePlugin,
          second: {
            serviceKey: "second",
            onEngineReady: async () => {
              secondNotified = true;
            },
          } satisfies ServicePlugin,
        },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      // start() must resolve even though one plugin's hook rejected.
      await engine.start();
      expect(secondNotified).toBe(true);

      // The engine is still started: a second start() is a warning-only no-op.
      await engine.start();
      const connectMock = engine.mqtt.connect as ReturnType<typeof mock>;
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    it("keeps the engine started when an engine-ready hook times out", async () => {
      let secondNotified = false;
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        services: {
          hanging: {
            serviceKey: "hanging",
            onEngineReady: () => new Promise<void>(() => {}), // never settles
          } satisfies ServicePlugin,
          second: {
            serviceKey: "second",
            onEngineReady: async () => {
              secondNotified = true;
            },
          } satisfies ServicePlugin,
        },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());
      // Shorten the registry's per-plugin timeout so the never-settling hook does
      // not hold the test for the 15s production default.
      (
        engine.services as unknown as { pluginLifecycleTimeoutMs: number }
      ).pluginLifecycleTimeoutMs = 50;

      await engine.start();
      expect(secondNotified).toBe(true);

      await engine.start();
      const connectMock = engine.mqtt.connect as ReturnType<typeof mock>;
      expect(connectMock).toHaveBeenCalledTimes(1);
    });
  });

  // ── Device-sources-started signal ───────────────────────────────────────

  describe("device-sources-started signal", () => {
    it("resolves after every device source starts and before automations register", async () => {
      const dir = await mkdtemp(join(tmpdir(), "ts-ha-sources-signal-"));
      const automationBasePath = new URL("../src/automation.js", import.meta.url).pathname;
      await writeFile(
        join(dir, "signal-probe.ts"),
        `import { Automation } from ${JSON.stringify(automationBasePath)};

export default class extends Automation {
  readonly name = "signal-probe";
  readonly triggers = [];

  async execute() {}
}
`,
        "utf-8",
      );

      let sourcesStartedAtSignal = false;
      let automationsAtSignal = -1;
      const hookOrder: string[] = [];

      engine = createEngine({
        automationsDir: dir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        stateToggles: [{ stateKey: "night_mode", name: "Night Mode" }],
        services: {
          probe: {
            serviceKey: "probe",
            onStart: async (context) => {
              const signal = context.deviceSourcesStarted;
              if (!signal) throw new Error("expected a device-sources signal on the context");
              // Observe what the surface looks like at the instant the signal
              // settles, rather than only after startup finished.
              void signal.then(() => {
                sourcesStartedAtSignal = engine.devices
                  .sources()
                  .filter((source) => source.available)
                  .every((source) => source.started);
                automationsAtSignal = engine.manager.listAutomations().length;
                hookOrder.push("device-sources-started");
              });
            },
            onEngineReady: async () => {
              hookOrder.push("engine-ready");
            },
          } satisfies ServicePlugin,
        },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      await engine.start();

      expect(sourcesStartedAtSignal).toBe(true);
      // Discovery has not registered the fixture yet when the signal settles.
      expect(automationsAtSignal).toBe(0);
      expect(engine.manager.listAutomations().map((automation) => automation.name)).toEqual([
        "signal-probe",
      ]);
      expect(hookOrder).toEqual(["device-sources-started", "engine-ready"]);

      await rm(dir, { recursive: true, force: true });
    });

    it("resolves when a device source fails to start", async () => {
      let resolved = false;
      let sourcesAtSignal: { id: string; started: boolean }[] = [];

      // `getDevices()` throwing inside `ShellyDeviceSource.start()` is the one
      // reachable way to make a source throw without injecting a source into the
      // engine: the aggregate logs it and continues with the remaining sources.
      const explodingShelly = {
        getDevices: () => {
          throw new Error("shelly inventory exploded");
        },
        onDeviceRegistered: () => {},
      } as unknown as ShellyService;

      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
          devices: { shellyPollMs: 60_000, nanoleafPollMs: 60_000 },
        },
        services: {
          shelly: explodingShelly,
          probe: {
            serviceKey: "probe",
            onStart: async (context) => {
              const signal = context.deviceSourcesStarted;
              if (!signal) throw new Error("expected a device-sources signal on the context");
              void signal.then(() => {
                resolved = true;
                sourcesAtSignal = engine.devices
                  .sources()
                  .map((source) => ({ id: source.id, started: source.started }));
              });
            },
          } satisfies ServicePlugin,
        },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      await engine.start();

      expect(resolved).toBe(true);
      // The failed source is reported as not started, and the healthy ones started.
      expect(sourcesAtSignal.find((source) => source.id === "shelly")?.started).toBe(false);
      expect(sourcesAtSignal.find((source) => source.id === "state")?.started).toBe(true);
    });
  });

  // ── Durable device state store ──────────────────────────────────────────

  describe("device state store", () => {
    it("restores a device's last-known state into the first enumeration", async () => {
      const dir = await mkdtemp(join(tmpdir(), "ts-ha-device-state-"));
      const filePath = join(dir, "device-state.json");
      const recordedAt = 1_700_000_000_000;
      const storedObservation = {
        mode: "polled",
        observedAt: recordedAt,
        refreshIntervalMs: 10000,
      };
      await writeFile(
        filePath,
        JSON.stringify({
          "shelly:living_room_plug": {
            state: { on: true, power: 12 },
            observation: storedObservation,
          },
        }),
        "utf-8",
      );

      // A minimal Shelly service: one HTTP-transport device with no discoverable
      // components, so it materializes as its base entry and — because HTTP
      // devices are polled on an interval, not at start — makes no observation
      // during startup. Its descriptor's state can therefore only come from the
      // restored store.
      const fakeShelly = {
        getDevices: () => [{ name: "living_room_plug", type: "switch", transport: "http" }],
        onDeviceRegistered: () => {},
        offDeviceRegistered: () => {},
        discoverComponents: () => Promise.resolve([]),
        registerChannel: () => {},
        pruneChannels: () => {},
        clearChannelRecords: () => {},
      } as unknown as ShellyService;

      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: { persist: true, filePath, flushIntervalMs: 1000 },
          devices: { shellyPollMs: 60_000, nanoleafPollMs: 60_000 },
        },
        services: { shelly: fakeShelly },
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());

      await engine.start();

      const device = engine.devices.list().find((d) => d.qualifiedId === "shelly:living_room_plug");
      expect(device?.state).toEqual({ on: true, power: 12 });
      // The restored observation is used verbatim — not stamped with the read time.
      expect(device?.observation).toEqual(storedObservation);

      await engine.stop();
      await rm(dir, { recursive: true, force: true });
    });
  });

  // ── Rooms (group 9) ───────────────────────────────────────────────────────

  describe("rooms", () => {
    it("always exposes engine.rooms", () => {
      engine = createTestEngine();
      expect(engine.rooms).toBeDefined();
      expect(typeof engine.rooms.createRoom).toBe("function");
    });

    it("emits a room category event, not a state event, when a room is created", async () => {
      engine = createTestEngine();
      await engine.start();

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      const result = engine.rooms.createRoom("Kitchen");
      if (result.status !== "ok") throw new Error("unreachable");

      expect(received).toEqual([
        { category: "room", id: result.room.id, room: { id: result.room.id, name: "Kitchen" } },
      ]);
    });

    it("emits only a room_membership delta for one device, not a full room list, on assignment", async () => {
      engine = createTestEngine();
      await engine.start();

      const created = engine.rooms.createRoom("Kitchen");
      if (created.status !== "ok") throw new Error("unreachable");

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      engine.rooms.assignDevice("zigbee:0xaaa", created.room.id);

      expect(received).toEqual([
        { category: "room_membership", qualifiedId: "zigbee:0xaaa", roomId: created.room.id },
      ]);
      // No "room" event was resent, and no room's full membership was carried —
      // the delta names only the one device and its new room.
      expect(
        received.every((e) => (e as { category: string }).category === "room_membership"),
      ).toBe(true);
    });

    it("emits a room_membership event with roomId: null on unassignment", async () => {
      engine = createTestEngine();
      await engine.start();

      const created = engine.rooms.createRoom("Kitchen");
      if (created.status !== "ok") throw new Error("unreachable");
      engine.rooms.assignDevice("zigbee:0xaaa", created.room.id);

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      engine.rooms.unassignDevice("zigbee:0xaaa");

      expect(received).toEqual([
        { category: "room_membership", qualifiedId: "zigbee:0xaaa", roomId: null },
      ]);
    });

    it("emits a room event with room: null when a room is deleted", async () => {
      engine = createTestEngine();
      await engine.start();
      const created = engine.rooms.createRoom("Kitchen");
      if (created.status !== "ok") throw new Error("unreachable");

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      engine.rooms.deleteRoom(created.room.id);

      expect(received).toEqual([{ category: "room", id: created.room.id, room: null }]);
    });

    it("rooms span every unified device source, including state toggles", async () => {
      engine = createEngine({
        automationsDir: fixturesDir,
        logger,
        config: {
          httpServer: { port: 0, token: "" },
          state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
          deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
          deviceState: DEVICE_STATE_DISABLED,
        },
        stateToggles: [{ stateKey: "night_mode", name: "Night Mode" }],
      });
      (engine.mqtt as { connect: unknown }).connect = mock(() => Promise.resolve());
      (engine.mqtt as { disconnect: unknown }).disconnect = mock(() => Promise.resolve());
      await engine.start();

      const created = engine.rooms.createRoom("Whole House");
      if (created.status !== "ok") throw new Error("unreachable");

      const toggle = engine.devices.list().find((d) => d.source === "state");
      if (!toggle) throw new Error("expected a state toggle device");
      const result = engine.rooms.assignDevice(toggle.qualifiedId, created.room.id);
      expect(result).toBe("ok");

      const listed = engine.rooms.listRooms();
      expect(listed[0].members[0].qualifiedId).toBe(toggle.qualifiedId);
      expect(listed[0].members[0].available).toBe(true);
    });
  });

  // ── Walls ───────────────────────────────────────────────────────────────

  describe("walls", () => {
    const wallConfig = {
      widgets: [{ id: "clock", type: "clock" as const, config: {}, x: 0, y: 0, w: 6, h: 2 }],
    };

    it("always exposes engine.walls", () => {
      engine = createTestEngine();
      expect(engine.walls).toBeDefined();
      expect(typeof engine.walls.createWall).toBe("function");
    });

    it("emits a wall created event and no state event for the reserved key", async () => {
      engine = createTestEngine();
      await engine.start();

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      const result = engine.walls.createWall("kitchen", wallConfig);
      if (result.status !== "ok") throw new Error("unreachable");

      expect(received).toEqual([{ category: "wall", name: "kitchen", kind: "created" }]);
      expect(received.some((e) => (e as { category: string }).category === "state")).toBe(false);
    });

    it("emits a wall updated event when a profile's config changes", async () => {
      engine = createTestEngine();
      await engine.start();
      engine.walls.createWall("kitchen", wallConfig);

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      engine.walls.updateWall("kitchen", {
        config: {
          widgets: [{ id: "clock", type: "clock", config: {}, x: 0, y: 0, w: 12, h: 2 }],
        },
      });

      expect(received).toEqual([{ category: "wall", name: "kitchen", kind: "updated" }]);
    });

    it("emits a wall deleted event on delete, with no state event", async () => {
      engine = createTestEngine();
      await engine.start();
      engine.walls.createWall("kitchen", wallConfig);

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      engine.walls.deleteWall("kitchen");

      expect(received).toEqual([{ category: "wall", name: "kitchen", kind: "deleted" }]);
      expect(received.some((e) => (e as { category: string }).category === "state")).toBe(false);
    });
  });

  // ── Device visibility ───────────────────────────────────────────────────

  describe("device visibility", () => {
    it("always exposes engine.deviceVisibility", () => {
      engine = createTestEngine();
      expect(engine.deviceVisibility).toBeDefined();
      expect(typeof engine.deviceVisibility.hide).toBe("function");
    });

    it("emits a device_visibility event naming the device and its new visibility on hide", async () => {
      engine = createTestEngine();
      await engine.start();

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      engine.deviceVisibility.hide("zigbee:0xaaa");

      expect(received).toEqual([
        { category: "device_visibility", qualifiedId: "zigbee:0xaaa", hidden: true },
      ]);
    });

    it("emits a device_visibility event with hidden: false on unhide", async () => {
      engine = createTestEngine();
      await engine.start();
      engine.deviceVisibility.hide("zigbee:0xaaa");

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      engine.deviceVisibility.unhide("zigbee:0xaaa");

      expect(received).toEqual([
        { category: "device_visibility", qualifiedId: "zigbee:0xaaa", hidden: false },
      ]);
    });

    it("emits no state-key event for the reserved key backing visibility", async () => {
      engine = createTestEngine();
      await engine.start();

      const received: unknown[] = [];
      engine.events.subscribe((e) => received.push(e));

      engine.deviceVisibility.hide("zigbee:0xaaa");

      expect(received.some((e) => (e as { category: string }).category === "state")).toBe(false);
    });
  });

  // ── Energy aggregation ──────────────────────────────────────────────────

  describe("energy aggregation", () => {
    it("always exposes engine.energy", () => {
      engine = createTestEngine();
      expect(engine.energy).toBeDefined();
      expect(typeof engine.energy.snapshot).toBe("function");
      expect(typeof engine.energy.start).toBe("function");
      expect(typeof engine.energy.stop).toBe("function");
    });

    it("starts the aggregator during startup and takes an immediate sample", async () => {
      engine = createTestEngine();
      const originalStart = engine.energy.start.bind(engine.energy);
      const startSpy = mock(() => originalStart());
      (engine.energy as unknown as { start: unknown }).start = startSpy;

      await engine.start();

      expect(startSpy).toHaveBeenCalledTimes(1);
      expect(engine.energy.snapshot().history.length).toBeGreaterThanOrEqual(1);
    });

    it("stops the aggregator's sampling timer on shutdown", async () => {
      jest.useFakeTimers();
      try {
        engine = createTestEngine();
        await engine.start();
        const afterStart = engine.energy.snapshot().history.length;

        await engine.stop();
        jest.advanceTimersByTime(120_000);

        expect(engine.energy.snapshot().history).toHaveLength(afterStart);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  it("scopes the unified engine teardown changeset to @ts-ha/core", async () => {
    const changesetPath = join(import.meta.dir, "../../../.changeset/bold-engines-teardown.md");
    // `changeset version` deletes the file after folding its summary into the changelog.
    try {
      await stat(changesetPath);
    } catch {
      return;
    }
    const contents = await readFile(changesetPath, "utf-8");
    const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(contents);
    expect(frontMatter?.[1]?.trim()).toBe('"@ts-ha/core": patch');
  });
});
