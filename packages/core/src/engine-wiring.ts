import type { WeatherService } from "@ts-ha/shared/types/weather";
import type { Logger } from "pino";
import { AutomationManager } from "./automation-manager.js";
import type { Config } from "./config.js";
import { AggregateDeviceSource } from "./device-sources/aggregate.js";
import { DeviceStateStore } from "./device-sources/device-state-store.js";
import { NanoleafDeviceSource } from "./device-sources/nanoleaf-source.js";
import { ShellyDeviceSource } from "./device-sources/shelly-source.js";
import { StateDeviceSource } from "./device-sources/state-source.js";
import { ZigbeeGroupDeviceSource } from "./device-sources/zigbee-group-source.js";
import { ZigbeeDeviceSource } from "./device-sources/zigbee-source.js";
import { DeviceVisibility } from "./device-visibility.js";
import { EnergyAggregator } from "./energy/energy-aggregator.js";
import type {
  EngineOptions,
  HomekitServiceContext,
  HomekitServiceFactory,
  ServiceFactory,
} from "./engine.js";
import type { EventBus } from "./events/event-bus.js";
import { wireStateEvents } from "./events/state-events.js";
import { HttpClient } from "./http/http-client.js";
import { HttpServer } from "./http/http-server.js";
import { MqttService } from "./mqtt/mqtt-service.js";
import { RoomManager } from "./room-manager.js";
import { CronScheduler } from "./scheduling/cron-scheduler.js";
import type { HomekitService } from "./services/homekit-service.js";
import { ServiceRegistry } from "./services/service-registry.js";
import type {
  ShellyService,
  ShellyServiceContext,
  ShellyServiceFactory,
} from "./services/shelly-service.js";
import { StateManager } from "./state/state-manager.js";
import { WallManager } from "./wall-manager.js";
import { DeviceRegistry, type DeviceRegistryPersistenceOptions } from "./zigbee/device-registry.js";

/** The constructed components produced by {@link buildEngineWiring}. */
export interface EngineWiring {
  mqtt: MqttService;
  cron: CronScheduler;
  http: HttpClient;
  stateManager: StateManager;
  serviceRegistry: ServiceRegistry;
  deviceRegistry: DeviceRegistry | null;
  deviceVisibility: DeviceVisibility;
  deviceStateStore: DeviceStateStore;
  deviceSources: AggregateDeviceSource;
  energyAggregator: EnergyAggregator;
  roomManager: RoomManager;
  wallManager: WallManager;
  weatherService: WeatherService | null;
  httpServer: HttpServer | null;
  manager: AutomationManager;
}

/**
 * Construct every engine component in dependency order and install the event wiring
 * they own. Internal to the engine facade; not part of the public API.
 */
export function buildEngineWiring(input: {
  options: EngineOptions;
  config: Config;
  logger: Logger;
  eventBus: EventBus;
}): EngineWiring {
  const { options, config, logger, eventBus } = input;

  // MQTT is constructed before the device sources that publish through it.
  const mqtt = new MqttService(config, logger.child({ service: "mqtt" }));
  const cron = new CronScheduler(logger.child({ service: "cron" }));
  const http = new HttpClient(logger.child({ service: "http" }));
  const stateManager = new StateManager(logger.child({ service: "state" }), {
    persist: options.state?.persist ?? config.state.persist,
    filePath: options.state?.filePath ?? config.state.filePath,
    flushIntervalMs: options.state?.flushIntervalMs ?? config.state.flushIntervalMs,
  });

  // Routes each state mutation to one typed category; unmapped reserved keys are excluded.
  wireStateEvents(stateManager, eventBus);

  const serviceRegistry = new ServiceRegistry();
  serviceRegistry.setLogger(logger.child({ service: "services" }));

  /** Resolve a direct service instance or factory; `null` when the value is `undefined`. */
  function resolveService<T>(
    value: T | ServiceFactory<T> | undefined,
    serviceKey: string,
  ): T | null {
    if (value === undefined) return null;
    return typeof value === "function"
      ? (value as ServiceFactory<T>)(http, logger.child({ service: serviceKey }))
      : value;
  }

  const notificationsValue = options.services?.notifications;
  const weatherValue = options.services?.weather;
  const shellyValue = options.services?.shelly;
  const nanoleafValue = options.services?.nanoleaf;
  const homekitValue = options.services?.homekit;
  const metricsValue = options.services?.metrics;

  const notificationService = resolveService(notificationsValue, "notifications");
  const weatherService = resolveService(weatherValue, "weather");
  const nanoleafService = resolveService(nanoleafValue, "nanoleaf");
  const metricsService = resolveService(metricsValue, "metrics");

  // Shelly needs mqtt so resolves eagerly; HomeKit resolves after its dependencies.
  const shellyService: ShellyService | null =
    shellyValue === undefined
      ? null
      : typeof shellyValue === "function"
        ? (shellyValue as ShellyServiceFactory)({
            http,
            mqtt,
            logger: logger.child({ service: "shelly" }),
          } satisfies ShellyServiceContext)
        : shellyValue;

  if (notificationService) serviceRegistry.register("notifications", notificationService);
  if (weatherService) serviceRegistry.register("weather", weatherService);
  if (shellyService) serviceRegistry.register("shelly", shellyService);
  if (nanoleafService) serviceRegistry.register("nanoleaf", nanoleafService);
  if (metricsService) serviceRegistry.register("metrics", metricsService);

  const deviceRegistryPersistence: DeviceRegistryPersistenceOptions = {
    persist: options.deviceRegistry?.persist ?? config.deviceRegistry.persist,
    filePath: options.deviceRegistry?.filePath ?? config.deviceRegistry.filePath,
  };

  const deviceRegistry = config.deviceRegistry.enabled
    ? new DeviceRegistry(
        mqtt,
        config,
        logger.child({ service: "device-registry" }),
        options.deviceRegistry?.names,
        deviceRegistryPersistence,
      )
    : null;

  if (!deviceRegistry) {
    logger.info(
      "Device registry disabled (DEVICE_REGISTRY_ENABLED=false) — set to true to enable automatic device discovery",
    );
  }

  // Persisted per-device hidden flag; depends only on StateManager, keeping ordering acyclic.
  const deviceVisibility = new DeviceVisibility(
    stateManager,
    logger.child({ service: "visibility" }),
  );

  // Its own SSE category, since the backing reserved key is excluded from the state stream.
  deviceVisibility.onChange(({ qualifiedId, hidden }) => {
    eventBus.emit({ category: "device_visibility", qualifiedId, hidden });
  });

  // Durable last-known state and observation per qualified id; loaded in start() before sources.
  const deviceStateStore = new DeviceStateStore(logger.child({ service: "device-state" }), {
    persist: options.deviceState?.persist ?? config.deviceState.persist,
    filePath: options.deviceState?.filePath ?? config.deviceState.filePath,
    flushIntervalMs: options.deviceState?.flushIntervalMs ?? config.deviceState.flushIntervalMs,
  });

  // Built before HomeKit, HTTP, and discovery so no automation sees a partial surface.
  const deviceSources = new AggregateDeviceSource(
    [
      new ZigbeeDeviceSource(
        deviceRegistry,
        mqtt,
        logger.child({ service: "devices-zigbee" }),
        deviceStateStore,
      ),
      new ZigbeeGroupDeviceSource(
        deviceRegistry,
        mqtt,
        logger.child({ service: "devices-zigbee-group" }),
        deviceStateStore,
      ),
      new ShellyDeviceSource(
        shellyService,
        mqtt,
        logger.child({ service: "devices-shelly" }),
        config.devices.shellyPollMs,
        deviceStateStore,
      ),
      new NanoleafDeviceSource(
        nanoleafService,
        logger.child({ service: "devices-nanoleaf" }),
        config.devices.nanoleafPollMs,
        deviceStateStore,
      ),
      new StateDeviceSource(
        stateManager,
        options.stateToggles ?? [],
        logger.child({ service: "devices-state" }),
        deviceStateStore,
      ),
    ],
    deviceVisibility,
    logger.child({ service: "devices" }),
  );

  // Started after deviceSources.start() so the first sample observes a populated surface.
  const energyAggregator = new EnergyAggregator(
    deviceSources,
    {
      sampleIntervalMs: config.energy.sampleIntervalMs,
      historyMinutes: config.energy.historyMinutes,
    },
    logger.child({ service: "energy" }),
  );

  // Room definitions span every unified device source, so they are constructed right after it.
  const roomManager = new RoomManager(
    stateManager,
    deviceSources,
    logger.child({ service: "rooms" }),
  );

  // Wall profiles depend only on the state store: addressed and stored by name.
  const wallManager = new WallManager(stateManager, logger.child({ service: "walls" }));

  // HomeKit reads devices through deviceSources; its resolver exists only for its context shape.
  const homekitService: HomekitService | null =
    homekitValue === undefined
      ? null
      : typeof homekitValue === "function"
        ? (homekitValue as HomekitServiceFactory)({
            http,
            logger: logger.child({ service: "homekit" }),
            devices: deviceSources,
            deviceVisibility,
          } satisfies HomekitServiceContext)
        : homekitValue;

  if (homekitService) serviceRegistry.register("homekit", homekitService);

  if (options.services) {
    const WELL_KNOWN = new Set([
      "notifications",
      "weather",
      "shelly",
      "nanoleaf",
      "homekit",
      "metrics",
    ]);
    for (const [key, value] of Object.entries(options.services)) {
      if (!WELL_KNOWN.has(key) && value !== undefined) {
        const resolved =
          typeof value === "function"
            ? (value as ServiceFactory<unknown>)(http, logger.child({ service: key }))
            : value;
        serviceRegistry.register(key, resolved);
      }
    }
  }

  const httpServerPort = config.httpServer.port;
  const httpServer =
    httpServerPort > 0
      ? new HttpServer(
          httpServerPort,
          mqtt,
          config.httpServer.token,
          logger.child({ service: "http-server" }),
        )
      : null;

  if (!httpServer) {
    logger.info(
      "HTTP server disabled (HTTP_PORT=0) — health probes and webhook triggers unavailable",
    );
  }

  const manager = new AutomationManager(
    mqtt,
    cron,
    http,
    stateManager,
    httpServer,
    config,
    logger.child({ service: "manager" }),
    serviceRegistry,
    deviceRegistry,
  );

  // Emitted from the same ExecutionRecorder run() that populates history, so they never disagree.
  manager.getExecutionRecorder().onCompletion(({ automation, trigger, durationMs, outcome }) => {
    eventBus.emit({ category: "automation_execution", automation, trigger, durationMs, outcome });
  });

  return {
    mqtt,
    cron,
    http,
    stateManager,
    serviceRegistry,
    deviceRegistry,
    deviceVisibility,
    deviceStateStore,
    deviceSources,
    energyAggregator,
    roomManager,
    wallManager,
    weatherService,
    httpServer,
    manager,
  };
}
