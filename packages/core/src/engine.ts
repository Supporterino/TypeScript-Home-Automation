import type { NotificationService } from "@ts-ha/shared/types/notification";
import type { WeatherService } from "@ts-ha/shared/types/weather";
import pino, { type Logger, multistream } from "pino";
import type { AutomationManager } from "./automation-manager.js";
import { type Config, loadConfig } from "./config.js";
import type { AggregateDeviceSource } from "./device-sources/aggregate.js";
import { wireDeviceEvents } from "./device-sources/device-event-bridge.js";
import type { DeviceStateStoreOptions } from "./device-sources/device-state-store.js";
import type { StateToggleConfig } from "./device-sources/state-source.js";
import type { DeviceVisibility } from "./device-visibility.js";
import type { EnergyAggregator } from "./energy/energy-aggregator.js";
import { buildEngineWiring } from "./engine-wiring.js";
import { EventBus } from "./events/event-bus.js";
import type { HttpClient } from "./http/http-client.js";
import { LogBuffer } from "./logging/log-buffer.js";
import type { MqttService } from "./mqtt/mqtt-service.js";
import type { RoomManager } from "./room-manager.js";
import type { HomekitService } from "./services/homekit-service.js";
import type { NanoleafService } from "./services/nanoleaf-service.js";
import type { PrometheusMetricsService } from "./services/prometheus-metrics-service";
import type { CoreContext } from "./services/service-plugin.js";
import type { ServiceRegistry } from "./services/service-registry.js";
import type { ShellyService, ShellyServiceFactory } from "./services/shelly-service.js";
import type { StateManager, StateManagerOptions } from "./state/state-manager.js";
import type { WallManager } from "./wall-manager.js";
import type { DeviceNiceNames, DeviceRegistry } from "./zigbee/device-registry.js";

/**
 * Construct the stdout-only logger used exclusively by the event stream's delivery
 * path; never a child of `logger`, so delivery logging cannot feed the `LogBuffer`.
 */
export function createStreamOnlyLogger(logLevel: Config["logLevel"]): Logger {
  return pino({ level: logLevel });
}

/** Factory for optional services; receives the shared `HttpClient` and a scoped `Logger`. */
export type ServiceFactory<T> = (http: HttpClient, logger: Logger) => T;

/** Context passed to a `HomekitServiceFactory`: `http`, `logger`, and the device accessor. */
export interface HomekitServiceContext {
  http: HttpClient;
  logger: Logger;
  devices: AggregateDeviceSource;
  /** The persisted, per-device hidden flag; HomeKit exposure filters through it directly. */
  deviceVisibility: DeviceVisibility;
}

/** Factory for `HomekitService`; receives a single {@link HomekitServiceContext} object. */
export type HomekitServiceFactory = (ctx: HomekitServiceContext) => HomekitService;

/** Options for creating an automation engine; defaults derive from environment variables. */
export interface EngineOptions {
  /** Directory containing automation files; each file default-exports an `Automation` subclass. */
  automationsDir: string;

  /**
   * Whether to scan subdirectories recursively for automation files.
   * @default false
   */
  recursive?: boolean;

  /** Override the environment-derived config. */
  config?: Partial<Config>;

  /** Provide your own pino logger; otherwise one is created from the config log level. */
  logger?: Logger;

  /** State manager options; state is always available in-memory regardless of persistence. */
  state?: StateManagerOptions;

  /** Zigbee2MQTT device registry options; only relevant when `DEVICE_REGISTRY_ENABLED=true`. */
  deviceRegistry?: {
    /** Human-readable name mappings. Used by `registry.getNiceName()`. */
    names?: DeviceNiceNames;
    /**
     * Whether to persist the device list and state on shutdown and restore on startup.
     * @default false
     */
    persist?: boolean;
    /**
     * Path to the device registry JSON persistence file.
     * @default "./device-registry.json"
     */
    filePath?: string;
  };

  /** Device state store options; the store is a seed and a reported observation always wins. */
  deviceState?: DeviceStateStoreOptions;

  /**
   * Boolean `StateManager` keys to present as devices through the unified device source.
   * @default []
   */
  stateToggles?: StateToggleConfig[];

  /** Optional services; well-known keys accept an instance or a `ServiceFactory`. */
  services?: {
    notifications?: NotificationService | ServiceFactory<NotificationService>;
    weather?: WeatherService | ServiceFactory<WeatherService>;
    shelly?: ShellyService | ShellyServiceFactory;
    nanoleaf?: NanoleafService | ServiceFactory<NanoleafService>;
    metrics?: PrometheusMetricsService | ServiceFactory<PrometheusMetricsService>;
    homekit?: HomekitService | HomekitServiceFactory;
    /** Any additional custom services registered under arbitrary keys. */
    [key: string]: unknown;
  };
}

/** A running automation engine, returned by `createEngine()`. */
export interface Engine {
  /** Start the engine: connect to MQTT and register all automations. */
  start(): Promise<void>;

  /** Gracefully stop the engine: unregister automations, stop crons, disconnect MQTT. */
  stop(): Promise<void>;

  /** The resolved configuration. */
  readonly config: Config;

  /** The logger instance. */
  readonly logger: Logger;

  /** Stdout-only pino instance used solely by the event stream's delivery path. */
  readonly streamLogger: Logger;

  /** The realtime event stream's shared publish/subscribe hub. */
  readonly events: EventBus;

  /** The MQTT service (for advanced usage). */
  readonly mqtt: MqttService;

  /** The HTTP client (for advanced usage). */
  readonly http: HttpClient;

  /** The shared state manager. */
  readonly state: StateManager;

  /** The notification service (if configured). */
  readonly notifications: NotificationService | null;

  /** The shared service registry. Use this to access any registered optional service. */
  readonly services: ServiceRegistry;

  /** The automation manager (for advanced usage, e.g. manual registration). */
  readonly manager: AutomationManager;

  /** The Zigbee2MQTT device registry; `null` when `DEVICE_REGISTRY_ENABLED` is `false`. */
  readonly deviceRegistry: DeviceRegistry | null;

  /** Aggregate accessor spanning every unified device source; always present. */
  readonly devices: AggregateDeviceSource;

  /** User-defined rooms grouping devices across every unified device source. */
  readonly rooms: RoomManager;

  /** Named wall profiles for the full-bleed wall surface. */
  readonly walls: WallManager;

  /** The persisted, per-device hidden flag. */
  readonly deviceVisibility: DeviceVisibility;

  /** Home-wide energy aggregator sampled after the device sources start. */
  readonly energy: EnergyAggregator;
}

/**
 * Create and configure an automation engine; the main entry point for using the framework
 * as a package.
 */
export function createEngine(options: EngineOptions): Engine {
  const envConfig = loadConfig();
  const config: Config = {
    ...envConfig,
    ...options.config,
    mqtt: {
      ...envConfig.mqtt,
      ...options.config?.mqtt,
    },
  };

  const logBuffer = new LogBuffer(2500);

  const logger =
    options.logger ??
    (() => {
      const isProd = process.env.NODE_ENV === "production";
      const prettyStream = isProd
        ? process.stdout
        : pino.transport({ target: "pino-pretty", options: { colorize: true } });
      const streams = multistream([{ stream: prettyStream }, { stream: logBuffer }]);
      return pino({ level: config.logLevel }, streams);
    })();

  // Separate from `logger`, so delivery logging cannot feed back into the log category.
  const streamLogger = createStreamOnlyLogger(config.logLevel);

  const eventBus = new EventBus();

  logBuffer.subscribe((entry) => {
    eventBus.emit({ category: "log", entry });
  });

  // Builds every component in dependency order and installs the event wiring they own.
  const {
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
  } = buildEngineWiring({ options, config, logger, eventBus });

  // Readiness: MQTT connected and engine finished starting, emitted only on change.
  let lastReadiness: boolean | null = null;
  const engineStartedRef = { started: false };
  const emitReadinessIfChanged = (): void => {
    const ready = mqtt.isConnected && engineStartedRef.started;
    if (ready !== lastReadiness) {
      lastReadiness = ready;
      eventBus.emit({ category: "readiness", ready });
    }
  };
  mqtt.onConnectionChange(() => emitReadinessIfChanged());

  let started = false;

  const safe = async (step: () => void | Promise<void>, label: string): Promise<void> => {
    try {
      await step();
    } catch (err) {
      logger.error({ err, step: label }, "Shutdown step failed");
    }
  };

  interface TeardownStep {
    readonly label: string;
    readonly run: () => void | Promise<void>;
    readonly gracefulOnly?: boolean;
  }

  // Declared teardown order; steps are isolated, and gracefulOnly steps skip on rollback.
  const teardownSteps: readonly TeardownStep[] = [
    { label: "stop-automations", run: () => manager.stopAll() },
    { label: "stop-cron", run: () => cron.stopAll() },
    { label: "stop-energy-aggregator", run: () => energyAggregator.stop() },
    { label: "stop-device-sources", run: () => deviceSources.stop() },
    { label: "stop-service-plugins", run: () => serviceRegistry.stopAll() },
    { label: "save-device-registry", run: () => deviceRegistry?.save(), gracefulOnly: true },
    { label: "stop-device-registry", run: () => deviceRegistry?.stop() },
    { label: "save-state", run: () => stateManager.flush(), gracefulOnly: true },
    { label: "save-device-state", run: () => deviceStateStore.flush(), gracefulOnly: true },
    { label: "disconnect-mqtt", run: () => mqtt.disconnect() },
    { label: "stop-http", run: () => httpServer?.stop() },
  ];

  const runTeardown = async (graceful: boolean): Promise<void> => {
    for (const step of teardownSteps) {
      if (!graceful && step.gracefulOnly) continue;
      await safe(step.run, step.label);
    }
  };

  return {
    config,
    logger,
    streamLogger,
    events: eventBus,
    mqtt,
    http,
    state: stateManager,
    get notifications(): NotificationService | null {
      return serviceRegistry.get<NotificationService>("notifications");
    },
    services: serviceRegistry,
    manager,
    deviceRegistry,
    devices: deviceSources,
    rooms: roomManager,
    walls: wallManager,
    deviceVisibility,
    energy: energyAggregator,

    async start(): Promise<void> {
      if (started) {
        logger.warn("Engine already started");
        return;
      }

      logger.info("Starting Home Automation Engine");

      if (httpServer && config.httpServer.token.length === 0) {
        logger.warn(
          "HTTP_TOKEN is empty — all API endpoints are unauthenticated. " +
            "Set the HTTP_TOKEN environment variable to secure the API.",
        );
      }

      try {
        httpServer?.setManagers(stateManager, manager, logBuffer);
        httpServer?.setDeviceSources(deviceSources);
        httpServer?.setRoomManager(roomManager);
        httpServer?.setWallManager(wallManager);
        httpServer?.setDeviceVisibility(deviceVisibility);
        httpServer?.setEventStream(eventBus, streamLogger);
        httpServer?.setEnergyAggregator(energyAggregator);
        httpServer?.setWeatherService(weatherService, config.weather);

        // Mount service plugin routes before the server starts listening.
        if (httpServer) {
          httpServer.mountServiceRoutes(serviceRegistry);
        }

        httpServer?.start();
        await stateManager.load();
        await deviceRegistry?.load();
        // Loaded after registry and before any source so restored records are enumerated.
        await deviceStateStore.load();

        // Device-sources signal resolves after sources start; never on failed startup.
        let resolveDeviceSourcesStarted: () => void = () => {};
        const deviceSourcesStarted = new Promise<void>((resolve) => {
          resolveDeviceSourcesStarted = resolve;
        });
        const coreCtx: CoreContext = {
          http,
          logger,
          deviceRegistry,
          executionRecorder: manager.getExecutionRecorder(),
          deviceSourcesStarted,
        };
        await serviceRegistry.startAll(coreCtx);

        // MQTT connects before device sources start: RPC requests no-op while disconnected.
        await mqtt.connect();

        // Started before automation discovery so no automation observes a partial device surface.
        await deviceSources.start();

        resolveDeviceSourcesStarted();

        // Started after the sources so the first sample observes the same device surface.
        energyAggregator.start();

        // Re-wired on every start() because deviceSources.stop() clears its listeners.
        wireDeviceEvents(deviceSources, eventBus, deviceStateStore);

        deviceRegistry?.start();
        const recursive = options.recursive ?? config.automations.recursive;
        await manager.discoverAndRegister(options.automationsDir, recursive);

        // Engine-ready hook is prompt-return; waiting plugins never delay readiness.
        await serviceRegistry.notifyEngineReady(coreCtx);

        started = true;
        httpServer?.setEngineStarted(true);
        engineStartedRef.started = true;
        emitReadinessIfChanged();
        logger.info(
          {
            automations: manager.listAutomations().length,
            services: serviceRegistry.keys().length,
            mqtt: config.mqtt.host,
            httpPort: config.httpServer.port > 0 ? config.httpServer.port : "disabled",
            deviceRegistry: config.deviceRegistry.enabled,
            statePersistence: options.state?.persist ?? config.state.persist,
          },
          "Home Automation Engine is running",
        );
      } catch (err) {
        logger.error({ err }, "Engine startup failed — rolling back");
        await runTeardown(false);
        started = false;
        engineStartedRef.started = false;
        emitReadinessIfChanged();
        throw err;
      }
    },

    async stop(): Promise<void> {
      if (!started) {
        return;
      }

      logger.info("Stopping Home Automation Engine");

      try {
        await safe(() => httpServer?.setEngineStarted(false), "unmark-http-started");
        engineStartedRef.started = false;
        emitReadinessIfChanged();
        await runTeardown(true);
      } finally {
        // Cleared even if a step threw, so the engine never stays "started" after partial teardown.
        started = false;
      }
      logger.info("Home Automation Engine stopped");
    },
  };
}
