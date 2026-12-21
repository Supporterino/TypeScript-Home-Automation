import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { NotificationService } from "@ts-ha/shared/types/notification";
import type { WeatherService } from "@ts-ha/shared/types/weather";
import type { Logger } from "pino";
import type { TriggerContext } from "../src/automation.js";
import type { Config } from "../src/config.js";
import type {
  EngineOptions,
  HomekitServiceContext,
  HomekitServiceFactory,
  ServiceFactory,
} from "../src/engine.js";
import { buildEngineWiring, type EngineWiring } from "../src/engine-wiring.js";
import { EventBus, type StreamEvent } from "../src/events/event-bus.js";
import type { HomekitService } from "../src/services/homekit-service.js";
import type { NanoleafService } from "../src/services/nanoleaf-service.js";
import type { PrometheusMetricsService } from "../src/services/prometheus-metrics-service.js";
import type {
  ShellyService,
  ShellyServiceContext,
  ShellyServiceFactory,
} from "../src/services/shelly-service.js";

const fixturesDir = new URL("./fixtures/empty", import.meta.url).pathname;

function createConfig(overrides: Partial<Config> = {}): Config {
  const base: Config = {
    mqtt: {
      host: "localhost",
      port: 1883,
      username: "",
      password: "",
      shellyRpcSrc: "ts-home-automation",
    },
    zigbee2mqttPrefix: "zigbee2mqtt",
    logLevel: "info",
    state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
    automations: { recursive: false },
    deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
    devices: { shellyPollMs: 10000, nanoleafPollMs: 10000 },
    deviceState: { persist: false, filePath: "./device-state.json", flushIntervalMs: 1000 },
    energy: { sampleIntervalMs: 60000, historyMinutes: 1440 },
    weather: { latitude: undefined, longitude: undefined, forecastDays: 3 },
    httpServer: { port: 0, token: "" },
    services: {},
  };
  return { ...base, ...overrides };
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

function childFor(recording: RecordingLogger, service: string): Logger | undefined {
  return recording.children.find((child) => child.binding.service === service)?.logger;
}

function buildWiring(
  input: { options?: EngineOptions; config?: Config; logger?: Logger; eventBus?: EventBus } = {},
): EngineWiring {
  return buildEngineWiring({
    options: input.options ?? createOptions(),
    config: input.config ?? createConfig(),
    logger: input.logger ?? createRecordingLogger().logger,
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
    expect(wiring.mqtt).toBeDefined();
    expect(wiring.cron).toBeDefined();
    expect(wiring.http).toBeDefined();
    expect(wiring.stateManager).toBeDefined();
    expect(wiring.serviceRegistry).toBeDefined();
    expect(wiring.deviceVisibility).toBeDefined();
    expect(wiring.deviceStateStore).toBeDefined();
    expect(wiring.deviceSources).toBeDefined();
    expect(wiring.energyAggregator).toBeDefined();
    expect(wiring.roomManager).toBeDefined();
    expect(wiring.wallManager).toBeDefined();
    expect(wiring.manager).toBeDefined();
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
    let receivedArgs: readonly [unknown, unknown] | null = null;

    const weatherFactory = ((http: unknown, childLogger: unknown) => {
      receivedArgs = [http, childLogger];
      return weatherResult;
    }) as ServiceFactory<WeatherService>;

    const wiring = buildWiring({
      options: createOptions({
        services: { notifications: notificationsInstance, weather: weatherFactory },
      }),
      logger: recording.logger,
    });

    expect(wiring.serviceRegistry.get("notifications")).toBe(notificationsInstance);
    expect(wiring.serviceRegistry.get("weather")).toBe(weatherResult);
    expect(wiring.weatherService).toBe(weatherResult);
    expect(receivedArgs).not.toBeNull();
    expect(receivedArgs?.[0]).toBe(wiring.http);
    expect(receivedArgs?.[1]).toBe(childFor(recording, "weather"));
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
    expect(wiring.weatherService).toBeNull();
  });

  it("Shelly and HomeKit factories receive their distinct contexts", () => {
    // scenario: Shelly and HomeKit factories receive their distinct contexts
    const recording = createRecordingLogger();
    const shellyResult = { marker: "shelly" } as unknown as ShellyService;
    const homekitResult = { marker: "homekit" } as unknown as HomekitService;
    let shellyContext: ShellyServiceContext | null = null;
    let homekitContext: HomekitServiceContext | null = null;

    const shellyFactory = ((ctx: ShellyServiceContext) => {
      shellyContext = ctx;
      return shellyResult;
    }) as ShellyServiceFactory;

    const homekitFactory = ((ctx: HomekitServiceContext) => {
      homekitContext = ctx;
      return homekitResult;
    }) as HomekitServiceFactory;

    const wiring = buildWiring({
      options: createOptions({
        services: { shelly: shellyFactory, homekit: homekitFactory },
      }),
      logger: recording.logger,
    });

    expect(wiring.serviceRegistry.get("shelly")).toBe(shellyResult);
    expect(wiring.serviceRegistry.get("homekit")).toBe(homekitResult);
    expect(shellyContext).not.toBeNull();
    expect(homekitContext).not.toBeNull();
    expect(shellyContext).toMatchObject({
      http: wiring.http,
      mqtt: wiring.mqtt,
      logger: childFor(recording, "shelly"),
    });
    expect(homekitContext).toMatchObject({
      http: wiring.http,
      logger: childFor(recording, "homekit"),
      devices: wiring.deviceSources,
      deviceVisibility: wiring.deviceVisibility,
    });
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
          notifications: notification,
          weather,
          shelly,
          nanoleaf,
          metrics,
          homekit,
          custom: { marker: "custom" },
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
    let receivedArgs: readonly [unknown, unknown] | null = null;

    const customFactory = ((http: unknown, childLogger: unknown) => {
      receivedArgs = [http, childLogger];
      return customFactoryResult;
    }) as ServiceFactory<unknown>;

    const wiring = buildWiring({
      options: createOptions({
        services: {
          notifications: { marker: "notifications" } as unknown as NotificationService,
          homekit: { marker: "homekit" } as unknown as HomekitService,
          "custom-instance": customInstance,
          "custom-factory": customFactory,
        },
      }),
      logger: recording.logger,
    });

    expect(wiring.serviceRegistry.get("custom-instance")).toBe(customInstance);
    expect(wiring.serviceRegistry.get("custom-factory")).toBe(customFactoryResult);
    expect(receivedArgs).not.toBeNull();
    expect(receivedArgs?.[0]).toBe(wiring.http);
    expect(receivedArgs?.[1]).toBe(childFor(recording, "custom-factory"));

    const keys = wiring.serviceRegistry.keys();
    expect(keys.indexOf("custom-instance")).toBeGreaterThan(keys.indexOf("homekit"));
    expect(keys.indexOf("custom-factory")).toBeGreaterThan(keys.indexOf("homekit"));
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
    const trigger: TriggerContext = { type: "cron", expression: "* * * * *" };

    await wiring.manager.getExecutionRecorder().run("my-automation", trigger, async () => {});

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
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
    ]) {
      expect(source).toContain(marker);
    }
  });
});
