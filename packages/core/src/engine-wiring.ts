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

/**
 * The constructed components produced by {@link buildEngineWiring}.
 */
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
 * Construct every engine component in dependency order and install the event
 * wiring they own. Internal to the engine facade; not part of the public API.
 */
export function buildEngineWiring(input: {
  options: EngineOptions;
  config: Config;
  logger: Logger;
  eventBus: EventBus;
}): EngineWiring {
  const { options, config, logger, eventBus } = input;

  // Initialize core services
  const mqtt = new MqttService(config, logger.child({ service: "mqtt" }));
  const cron = new CronScheduler(logger.child({ service: "cron" }));
  const http = new HttpClient(logger.child({ service: "http" }));
  const stateManager = new StateManager(logger.child({ service: "state" }), {
    persist: options.state?.persist ?? config.state.persist,
    filePath: options.state?.filePath ?? config.state.filePath,
    flushIntervalMs: options.state?.flushIntervalMs ?? config.state.flushIntervalMs,
  });

  // Route every state mutation to exactly one typed category; reserved keys are
  // mapped by namespace, and every other reserved key is excluded from the stream.
  wireStateEvents(stateManager, eventBus);

  // ── Service registry ──────────────────────────────────────────────────────

  const serviceRegistry = new ServiceRegistry();
  serviceRegistry.setLogger(logger.child({ service: "services" }));

  /**
   * Resolve a service value that may be a direct instance or a factory function.
   * Returns `null` when the value is `undefined`.
   */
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

  // ShellyService needs mqtt in addition to the standard (http, logger) pair,
  // so it cannot use the generic resolveService helper. mqtt is constructed
  // above, so this can resolve eagerly (unlike homekit, which additionally
  // depends on deviceRegistry/shelly/state constructed further down).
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

  // ── Device registry ───────────────────────────────────────────────────────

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

  // ── Device visibility ────────────────────────────────────────────────────
  //
  // A persisted, per-device hidden flag that the aggregate stamps onto every
  // descriptor. Depends only on `StateManager`, keeping this ordering acyclic.
  const deviceVisibility = new DeviceVisibility(
    stateManager,
    logger.child({ service: "visibility" }),
  );

  // A visibility change rides its own SSE category, since its reserved backing
  // key is excluded from the `state` category above.
  deviceVisibility.onChange(({ qualifiedId, hidden }) => {
    eventBus.emit({ category: "device_visibility", qualifiedId, hidden });
  });

  // ── Device state store ────────────────────────────────────────────────────
  //
  // One durable home for every device's last-known state and the observation that
  // produced it, keyed by qualified id. Loaded in `start()` before the sources,
  // so a restored value is available to the first enumeration.
  const deviceStateStore = new DeviceStateStore(logger.child({ service: "device-state" }), {
    persist: options.deviceState?.persist ?? config.deviceState.persist,
    filePath: options.deviceState?.filePath ?? config.deviceState.filePath,
    flushIntervalMs: options.deviceState?.flushIntervalMs ?? config.deviceState.flushIntervalMs,
  });

  // ── Unified device sources ────────────────────────────────────────────────
  //
  // Constructed before HomekitService, the HTTP server, and automation discovery,
  // so no automation's onStart() observes a partially constructed device surface.
  // The source set is fixed and started/stopped directly by the engine.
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

  // Home-wide energy aggregation. Its sampling timer is started after
  // `deviceSources.start()` so the first sample observes a populated surface.
  const energyAggregator = new EnergyAggregator(
    deviceSources,
    {
      sampleIntervalMs: config.energy.sampleIntervalMs,
      historyMinutes: config.energy.historyMinutes,
    },
    logger.child({ service: "energy" }),
  );

  // User-defined rooms span every unified device source, so they are constructed
  // right after `deviceSources`.
  const roomManager = new RoomManager(
    stateManager,
    deviceSources,
    logger.child({ service: "rooms" }),
  );

  // Named wall profiles depend only on the state store: addressed and stored by
  // name in the reserved namespace, with no device knowledge.
  const wallManager = new WallManager(stateManager, logger.child({ service: "walls" }));

  // HomekitService reads every device family through `deviceSources`, so it uses
  // its own resolver only for its distinct context shape, not a dependency order.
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

  // Register any additional custom services from the services map.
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

  // ── HTTP server ───────────────────────────────────────────────────────────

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

  // Broadcast the automation_execution category from the same ExecutionRecorder
  // run() that populates execution history, so the two can never disagree.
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
