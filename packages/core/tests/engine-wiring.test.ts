import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NotificationService } from "@ts-ha/shared/types/notification";
import type { WeatherService } from "@ts-ha/shared/types/weather";
import pino, { type Logger } from "pino";
import type { TriggerContext } from "../src/automation.js";
import { AutomationManager } from "../src/automation-manager.js";
import { type Config, loadConfig } from "../src/config.js";
import { AggregateDeviceSource } from "../src/device-sources/aggregate.js";
import { DeviceStateStore } from "../src/device-sources/device-state-store.js";
import { DeviceVisibility } from "../src/device-visibility.js";
import { EnergyAggregator } from "../src/energy/energy-aggregator.js";
import type {
  EngineOptions,
  HomekitServiceContext,
  HomekitServiceFactory,
  ServiceFactory,
} from "../src/engine.js";
import { buildEngineWiring, type EngineWiring } from "../src/engine-wiring.js";
import { EventBus, type StreamEvent } from "../src/events/event-bus.js";
import { HttpClient } from "../src/http/http-client.js";
import { MqttService } from "../src/mqtt/mqtt-service.js";
import { RoomManager } from "../src/room-manager.js";
import { CronScheduler } from "../src/scheduling/cron-scheduler.js";
import type { HomekitService } from "../src/services/homekit-service.js";
import type { NanoleafService } from "../src/services/nanoleaf-service.js";
import type { PrometheusMetricsService } from "../src/services/prometheus-metrics-service.js";
import { ServiceRegistry } from "../src/services/service-registry.js";
import type {
  ShellyService,
  ShellyServiceContext,
  ShellyServiceFactory,
} from "../src/services/shelly-service.js";
import { StateManager } from "../src/state/state-manager.js";
import { WallManager } from "../src/wall-manager.js";

const logger = pino({ level: "silent" });
const fixturesDir = new URL("./fixtures/empty", import.meta.url).pathname;

function createConfig(overrides: Partial<Config> = {}): Config {
  const base = loadConfig();
  const deterministic: Config = {
    ...base,
    state: { ...base.state, persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
    deviceRegistry: {
      ...base.deviceRegistry,
      enabled: false,
      persist: false,
      filePath: "./device-registry.json",
    },
    deviceState: {
      ...base.deviceState,
      persist: false,
      filePath: "./device-state.json",
      flushIntervalMs: 1000,
    },
    httpServer: { ...base.httpServer, port: 0, token: "" },
  };
  return { ...deterministic, ...overrides };
}

function requireValue<T>(value: T | null, label: string): T {
  if (value === null) {
    throw new Error(`Expected ${label} to be set`);
  }
  return value;
}

function createOptions(overrides: Partial<EngineOptions> = {}): EngineOptions {
  return { automationsDir: fixturesDir, ...overrides };
}

interface RecordingChild {
  readonly binding: Record<string, unknown>;
  readonly logger: Logger;
}

interface RecordingLogger {
  readonly logger: Logger;
  readonly childBindings: Array<Record<string, unknown>>;
  readonly children: RecordingChild[];
  readonly infoMessages: unknown[];
}

/** A pino-shaped test double that records root-level child bindings and info messages. */
function createRecordingLogger(): RecordingLogger {
  const childBindings: Array<Record<string, unknown>> = [];
  const children: RecordingChild[] = [];
  const infoMessages: unknown[] = [];

  const makeChild = (): Logger => {
    const child = {
      child: () => makeChild(),
      info: () => {},
      warn: () => {},
      debug: () => {},
      trace: () => {},
      error: () => {},
    };
    return child as unknown as Logger;
  };

  const root = {
    child: (binding: Record<string, unknown>) => {
      childBindings.push(binding);
      const child = makeChild();
      children.push({ binding, logger: child });
      return child;
    },
    info: (message: unknown) => {
      infoMessages.push(message);
    },
    warn: () => {},
    debug: () => {},
    trace: () => {},
    error: () => {},
  };

  return { logger: root as unknown as Logger, childBindings, children, infoMessages };
}

function childFor(recording: RecordingLogger, service: string): Logger {
  const child = recording.children.find((entry) => entry.binding.service === service);
  if (!child) {
    throw new Error(`Expected a child logger for "${service}"`);
  }
  return child.logger;
}

function buildWiring(
  input: { options?: EngineOptions; config?: Config; logger?: Logger; eventBus?: EventBus } = {},
): EngineWiring {
  return buildEngineWiring({
    options: input.options ?? createOptions(),
    config: input.config ?? createConfig(),
    logger: input.logger ?? logger,
    eventBus: input.eventBus ?? new EventBus(),
  });
}

describe("buildEngineWiring", () => {
  it("The builder returns the constructed components", () => {
    // scenario: The builder returns the constructed components
    const wiring = buildWiring();

    expect(Object.keys(wiring).sort()).toEqual([
      "cron",
      "deviceRegistry",
      "deviceSources",
      "deviceStateStore",
      "deviceVisibility",
      "energyAggregator",
      "http",
      "httpServer",
      "manager",
      "mqtt",
      "roomManager",
      "serviceRegistry",
      "stateManager",
      "wallManager",
      "weatherService",
    ]);
    expect(wiring.deviceRegistry).toBeNull();
    expect(wiring.httpServer).toBeNull();
    expect(wiring.weatherService).toBeNull();
    expect(wiring.serviceRegistry.keys()).toEqual([]);
    expect(wiring.mqtt).toBeInstanceOf(MqttService);
    expect(wiring.cron).toBeInstanceOf(CronScheduler);
    expect(wiring.http).toBeInstanceOf(HttpClient);
    expect(wiring.stateManager).toBeInstanceOf(StateManager);
    expect(wiring.serviceRegistry).toBeInstanceOf(ServiceRegistry);
    expect(wiring.deviceVisibility).toBeInstanceOf(DeviceVisibility);
    expect(wiring.deviceStateStore).toBeInstanceOf(DeviceStateStore);
    expect(wiring.deviceSources).toBeInstanceOf(AggregateDeviceSource);
    expect(wiring.energyAggregator).toBeInstanceOf(EnergyAggregator);
    expect(wiring.roomManager).toBeInstanceOf(RoomManager);
    expect(wiring.wallManager).toBeInstanceOf(WallManager);
    expect(wiring.manager).toBeInstanceOf(AutomationManager);
  });

  it("The wiring module is absent from the public surface", () => {
    // scenario: The wiring module is absent from the public surface
    const indexSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    const inventorySource = readFileSync(
      new URL("../../../scripts/contract-inventory.json", import.meta.url),
      "utf8",
    );

    expect(indexSource).not.toContain("engine-wiring");
    expect(indexSource).not.toContain("buildEngineWiring");
    expect(inventorySource).not.toContain("engine-wiring");
    expect(inventorySource).not.toContain("buildEngineWiring");
  });

  it("An instance is registered as-is and a factory receives http and a child logger", () => {
    // scenario: An instance is registered as-is and a factory receives http and a child logger
    const recording = createRecordingLogger();
    const notificationsInstance = { marker: "notifications" } as unknown as NotificationService;
    const weatherResult = { marker: "weather" } as unknown as WeatherService;
    const receivedArgs: Array<readonly [unknown, unknown]> = [];

    const weatherFactory: ServiceFactory<WeatherService> = (http, childLogger) => {
      receivedArgs.push([http, childLogger]);
      return weatherResult;
    };

    const wiring = buildWiring({
      options: createOptions({
        services: { notifications: notificationsInstance, weather: weatherFactory },
      }),
      logger: recording.logger,
    });

    expect(wiring.serviceRegistry.get<NotificationService>("notifications")).toBe(
      notificationsInstance,
    );
    expect(wiring.serviceRegistry.get<WeatherService>("weather")).toBe(weatherResult);
    expect(wiring.weatherService).toBe(weatherResult);
    expect(receivedArgs).toHaveLength(1);
    const args = receivedArgs[0];
    expect(args?.[0]).toBe(wiring.http);
    expect(args?.[1]).toBe(childFor(recording, "weather"));
  });

  it("Undefined services are skipped", () => {
    // scenario: Undefined services are skipped
    const recording = createRecordingLogger();
    const wiring = buildWiring({
      options: createOptions({
        services: { notifications: undefined, weather: undefined },
      }),
      logger: recording.logger,
    });

    expect(wiring.serviceRegistry.keys()).toEqual([]);
    expect(wiring.serviceRegistry.has("notifications")).toBe(false);
    expect(wiring.serviceRegistry.has("weather")).toBe(false);
    expect(wiring.weatherService).toBeNull();
  });

  it("Shelly and HomeKit factories receive their distinct contexts", () => {
    // scenario: Shelly and HomeKit factories receive their distinct contexts
    const recording = createRecordingLogger();
    const shellyResult = { marker: "shelly" } as unknown as ShellyService;
    const homekitResult = { marker: "homekit" } as unknown as HomekitService;
    const shellyContexts: ShellyServiceContext[] = [];
    const homekitContexts: HomekitServiceContext[] = [];

    const shellyFactory: ShellyServiceFactory = (ctx) => {
      shellyContexts.push(ctx);
      return shellyResult;
    };

    const homekitFactory: HomekitServiceFactory = (ctx) => {
      homekitContexts.push(ctx);
      return homekitResult;
    };

    const wiring = buildWiring({
      options: createOptions({
        services: { shelly: shellyFactory, homekit: homekitFactory },
      }),
      logger: recording.logger,
    });

    expect(shellyContexts).toHaveLength(1);
    expect(homekitContexts).toHaveLength(1);
    const shelly = requireValue(shellyContexts[0] ?? null, "shelly context");
    const homekit = requireValue(homekitContexts[0] ?? null, "homekit context");
    expect(Object.keys(shelly).sort()).toEqual(["http", "logger", "mqtt"]);
    expect(shelly.http).toBe(wiring.http);
    expect(shelly.mqtt).toBe(wiring.mqtt);
    expect(shelly.logger).toBe(childFor(recording, "shelly"));
    expect(Object.keys(homekit).sort()).toEqual(["deviceVisibility", "devices", "http", "logger"]);
    expect(homekit.http).toBe(wiring.http);
    expect(homekit.logger).toBe(childFor(recording, "homekit"));
    expect(homekit.devices).toBe(wiring.deviceSources);
    expect(homekit.deviceVisibility).toBe(wiring.deviceVisibility);
    expect(wiring.serviceRegistry.has("shelly")).toBe(true);
    expect(wiring.serviceRegistry.get<ShellyService>("shelly")).toBe(shellyResult);
    expect(wiring.serviceRegistry.has("homekit")).toBe(true);
    expect(wiring.serviceRegistry.get<HomekitService>("homekit")).toBe(homekitResult);
  });

  it("Well-known services register before HomeKit and custom services", () => {
    // scenario: Well-known services register before HomeKit and custom services
    const notification = { marker: "notifications" } as unknown as NotificationService;
    const weather = { marker: "weather" } as unknown as WeatherService;
    const shelly = { marker: "shelly" } as unknown as ShellyService;
    const nanoleaf = { marker: "nanoleaf" } as unknown as NanoleafService;
    const metrics = { marker: "metrics" } as unknown as PrometheusMetricsService;
    const homekit = { marker: "homekit" } as unknown as HomekitService;

    const wiring = buildWiring({
      options: createOptions({
        services: {
          custom: { marker: "custom" },
          homekit,
          metrics,
          nanoleaf,
          shelly,
          weather,
          notifications: notification,
        },
      }),
    });

    expect(wiring.serviceRegistry.keys()).toEqual([
      "notifications",
      "weather",
      "shelly",
      "nanoleaf",
      "metrics",
      "homekit",
      "custom",
    ]);
  });

  it("Custom services accept instances and factories", () => {
    // scenario: Custom services accept instances and factories
    const recording = createRecordingLogger();
    const customInstance = { marker: "custom-instance" };
    const customFactoryResult = { marker: "custom-factory" };
    const receivedArgs: Array<readonly [unknown, unknown]> = [];

    const customFactory: ServiceFactory<unknown> = (http, childLogger) => {
      receivedArgs.push([http, childLogger]);
      return customFactoryResult;
    };

    const wiring = buildWiring({
      options: createOptions({
        services: {
          "custom-factory": customFactory,
          "custom-instance": customInstance,
          homekit: { marker: "homekit" } as unknown as HomekitService,
          notifications: { marker: "notifications" } as unknown as NotificationService,
        },
      }),
      logger: recording.logger,
    });

    expect(wiring.serviceRegistry.get<{ marker: string }>("custom-instance")).toBe(customInstance);
    expect(wiring.serviceRegistry.get<{ marker: string }>("custom-factory")).toBe(
      customFactoryResult,
    );
    expect(receivedArgs).toHaveLength(1);
    const args = receivedArgs[0];
    expect(args?.[0]).toBe(wiring.http);
    expect(args?.[1]).toBe(childFor(recording, "custom-factory"));
    expect(wiring.serviceRegistry.keys()).toEqual([
      "notifications",
      "homekit",
      "custom-factory",
      "custom-instance",
    ]);
  });

  it("State changes are wired eagerly", () => {
    // scenario: State changes are wired eagerly
    const eventBus = new EventBus();
    const received: StreamEvent[] = [];
    eventBus.subscribe((event) => received.push(event));
    const wiring = buildWiring({ eventBus });

    wiring.stateManager.set("night_mode", true);

    expect(received).toEqual([
      { category: "state", key: "night_mode", value: true, previous: undefined },
    ]);
  });

  it("A visibility change emits the device_visibility event", () => {
    // scenario: A visibility change emits the device_visibility event
    const eventBus = new EventBus();
    const received: StreamEvent[] = [];
    eventBus.subscribe((event) => received.push(event));
    const wiring = buildWiring({ eventBus });

    wiring.deviceVisibility.hide("zigbee:0xaaa");

    expect(received).toEqual([
      { category: "device_visibility", qualifiedId: "zigbee:0xaaa", hidden: true },
    ]);
  });

  it("An execution completion emits the automation_execution event", async () => {
    // scenario: An execution completion emits the automation_execution event
    const eventBus = new EventBus();
    const received: StreamEvent[] = [];
    eventBus.subscribe((event) => received.push(event));
    const wiring = buildWiring({ eventBus });
    const trigger: TriggerContext = {
      type: "state",
      key: "night_mode",
      newValue: true,
      oldValue: false,
    };

    await wiring.manager.getExecutionRecorder().run("my-automation", trigger, async () => {});

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({
      category: "automation_execution",
      automation: "my-automation",
      trigger,
      durationMs: expect.any(Number),
      outcome: "success",
    });
  });

  it("Components construct in the preserved order", () => {
    // scenario: Components construct in the preserved order
    const source = readFileSync(new URL("../src/engine-wiring.ts", import.meta.url), "utf8");
    const markers = [
      "new MqttService",
      "new CronScheduler",
      "new HttpClient",
      "new StateManager",
      "wireStateEvents(stateManager, eventBus)",
      "new ServiceRegistry",
      "new DeviceRegistry",
      "new DeviceVisibility",
      "deviceVisibility.onChange",
      "new DeviceStateStore",
      "new AggregateDeviceSource",
      "new ZigbeeDeviceSource",
      "new ZigbeeGroupDeviceSource",
      "new ShellyDeviceSource",
      "new NanoleafDeviceSource",
      "new StateDeviceSource",
      "new EnergyAggregator",
      "new RoomManager",
      "new WallManager",
      "const homekitService",
      "for (const [key, value] of Object.entries(options.services))",
      "new HttpServer",
      "new AutomationManager",
      "manager.getExecutionRecorder().onCompletion",
    ];

    let previousIndex = -1;
    for (const marker of markers) {
      const index = source.indexOf(marker);
      expect(index).toBeGreaterThan(-1);
      expect(index).toBeGreaterThan(previousIndex);
      previousIndex = index;
    }
  });

  it("Ordering and durability invariants survive", () => {
    // scenario: Ordering and durability invariants survive
    const source = readFileSync(new URL("../src/engine-wiring.ts", import.meta.url), "utf8");

    expect(source).toContain("MQTT is constructed before the device sources");
    expect(source.indexOf("new MqttService")).toBeLessThan(
      source.indexOf("new AggregateDeviceSource"),
    );
  });

  it("Child loggers keep their service bindings", () => {
    // scenario: Child loggers keep their service bindings
    const recording = createRecordingLogger();
    buildWiring({ logger: recording.logger });

    expect(recording.childBindings).toEqual([
      { service: "mqtt" },
      { service: "cron" },
      { service: "http" },
      { service: "state" },
      { service: "services" },
      { service: "visibility" },
      { service: "device-state" },
      { service: "devices-zigbee" },
      { service: "devices-zigbee-group" },
      { service: "devices-shelly" },
      { service: "devices-nanoleaf" },
      { service: "devices-state" },
      { service: "devices" },
      { service: "energy" },
      { service: "rooms" },
      { service: "walls" },
      { service: "manager" },
    ]);
  });

  it("Disabled components log their existing messages", () => {
    // scenario: Disabled components log their existing messages
    const recording = createRecordingLogger();
    buildWiring({ logger: recording.logger });

    expect(recording.infoMessages).toEqual([
      "Device registry disabled (DEVICE_REGISTRY_ENABLED=false) — set to true to enable automatic device discovery",
      "HTTP server disabled (HTTP_PORT=0) — health probes and webhook triggers unavailable",
    ]);
  });

  it("The existing engine suite passes unchanged", () => {
    // scenario: The existing engine suite passes unchanged
    const result = Bun.spawnSync({
      cmd: [process.execPath, "test", "tests/engine.test.ts", "--conditions=development"],
      cwd: resolve(import.meta.dir, ".."),
      env: { ...process.env },
    });
    const stdout = new TextDecoder().decode(result.stdout);
    const stderr = new TextDecoder().decode(result.stderr);
    const output = `${stdout}\n${stderr}`;

    expect(result.exitCode, output).toBe(0);
    expect(output).toContain("0 fail");
  }, 30_000);

  it("Public exports and type-only imports are preserved", () => {
    // scenario: Public exports and type-only imports are preserved
    const wiringSource = readFileSync(new URL("../src/engine-wiring.ts", import.meta.url), "utf8");
    const engineSource = readFileSync(new URL("../src/engine.ts", import.meta.url), "utf8");
    const indexSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    const engineImports = wiringSource.match(
      /import\s+(?:type\s+)?[^;]*?from\s+["']\.\/engine\.js["']/g,
    );

    expect(engineImports).not.toBeNull();
    expect(engineImports?.length ?? 0).toBeGreaterThan(0);
    for (const statement of engineImports ?? []) {
      expect(statement.startsWith("import type")).toBe(true);
    }

    expect(engineSource).toContain("export function createEngine");
    expect(engineSource).toContain("export function createStreamOnlyLogger");
    expect(engineSource).toContain("export interface Engine");
    expect(engineSource).toContain("export interface EngineOptions");
    expect(engineSource).toContain("export interface HomekitServiceContext");
    expect(engineSource).toContain("export type HomekitServiceFactory");
    expect(engineSource).toContain("export type ServiceFactory");

    for (const name of [
      "createEngine",
      "createStreamOnlyLogger",
      "Engine",
      "EngineOptions",
      "HomekitServiceContext",
      "HomekitServiceFactory",
      "ServiceFactory",
    ]) {
      expect(indexSource).toContain(name);
    }
    expect(indexSource).not.toContain("engine-wiring");
    expect(indexSource).not.toContain("buildEngineWiring");
  });

  it("State mapping stays out of the wiring module", () => {
    // scenario: State Mapping Stays Out of Engine and Wiring Modules
    const source = readFileSync(new URL("../src/engine-wiring.ts", import.meta.url), "utf8");

    expect(source).toContain('from "./events/state-events.js"');
    expect(source).toContain("wireStateEvents(stateManager, eventBus)");
    expect(source).not.toContain("AUTOMATION_ENABLED_PREFIX");
    expect(source).not.toContain("ROOM_PREFIX");
    expect(source).not.toContain("ROOM_ASSIGNMENT_PREFIX");
    expect(source).not.toContain("WALL_PREFIX");
    expect(source).not.toContain("isReservedStateKey");
    expect(source).not.toContain("onAnyChange");
  });
});

describe("engine delegation", () => {
  it("The engine delegates the mapping to the helper", () => {
    // scenario: The engine delegates the mapping to the helper
    const wiringSource = readFileSync(new URL("../src/engine-wiring.ts", import.meta.url), "utf8");
    const engineSource = readFileSync(new URL("../src/engine.ts", import.meta.url), "utf8");

    expect(wiringSource.match(/wireStateEvents\(stateManager, eventBus\)/g)).toHaveLength(1);
    expect(engineSource).not.toContain("wireStateEvents");
  });

  it("The mapping remains only in the helper", () => {
    // scenario: The mapping remains only in the helper
    const engineSource = readFileSync(new URL("../src/engine.ts", import.meta.url), "utf8");
    const wiringSource = readFileSync(new URL("../src/engine-wiring.ts", import.meta.url), "utf8");

    for (const source of [engineSource, wiringSource]) {
      expect(source).not.toContain("AUTOMATION_ENABLED_PREFIX");
      expect(source).not.toContain("ROOM_PREFIX");
      expect(source).not.toContain("ROOM_ASSIGNMENT_PREFIX");
      expect(source).not.toContain("WALL_PREFIX");
      expect(source).not.toContain("isReservedStateKey");
      expect(source).not.toContain("onAnyChange");
    }
  });

  it("createEngine consumes the wiring result and constructs no components", () => {
    // scenario: createEngine consumes the wiring result and constructs no components
    const source = readFileSync(new URL("../src/engine.ts", import.meta.url), "utf8");

    expect(source).toContain('from "./engine-wiring.js"');
    expect(source).toContain("buildEngineWiring({ options, config, logger, eventBus })");
    for (const construction of [
      "new MqttService",
      "new CronScheduler",
      "new HttpClient",
      "new StateManager",
      "new ServiceRegistry",
      "new DeviceRegistry",
      "new DeviceVisibility",
      "new DeviceStateStore",
      "new AggregateDeviceSource",
      "new ZigbeeDeviceSource",
      "new ZigbeeGroupDeviceSource",
      "new ShellyDeviceSource",
      "new NanoleafDeviceSource",
      "new StateDeviceSource",
      "new EnergyAggregator",
      "new RoomManager",
      "new WallManager",
      "new HttpServer",
      "new AutomationManager",
    ]) {
      expect(source).not.toContain(construction);
    }
    expect(source).not.toContain("resolveService");
    expect(source).not.toContain("WELL_KNOWN");
  });

  it("engine.ts retains config, logging, readiness, teardown, and lifecycle", () => {
    // scenario: engine.ts retains config, logging, readiness, teardown, and lifecycle
    const source = readFileSync(new URL("../src/engine.ts", import.meta.url), "utf8");

    for (const marker of [
      "loadConfig()",
      "new LogBuffer(2500)",
      "createStreamOnlyLogger",
      "new EventBus()",
      "logBuffer.subscribe",
      "emitReadinessIfChanged",
      "mqtt.onConnectionChange",
      "teardownSteps",
      "runTeardown",
      "async start()",
      "async stop()",
      "wireDeviceEvents",
      "CoreContext",
      "return {",
      "streamLogger",
      "events: eventBus",
      "rooms: roomManager",
      "walls: wallManager",
      "energy: energyAggregator",
    ]) {
      expect(source).toContain(marker);
    }

    const startIndex = source.indexOf("async start()");
    const stopIndex = source.indexOf("async stop()");
    const wireDeviceEventsCall = "wireDeviceEvents(deviceSources, eventBus, deviceStateStore)";
    expect(startIndex).toBeGreaterThan(-1);
    expect(stopIndex).toBeGreaterThan(startIndex);
    expect(source.indexOf(wireDeviceEventsCall)).toBeGreaterThan(startIndex);
    expect(source.indexOf(wireDeviceEventsCall)).toBeLessThan(stopIndex);
  });
});
