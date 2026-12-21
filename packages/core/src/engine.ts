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
 * Construct the stdout-only logger used exclusively by the event stream's
 * delivery path. Always a second pino instance, never a child of the caller's
 * logger, so delivery logging can never feed the `LogBuffer`.
 */
export function createStreamOnlyLogger(logLevel: Config["logLevel"]): Logger {
  return pino({ level: logLevel });
}

/**
 * Factory function type for optional services: receives the engine's shared
 * `HttpClient` and a scoped `Logger`.
 */
export type ServiceFactory<T> = (http: HttpClient, logger: Logger) => T;

/**
 * Dependency context passed to a `HomekitServiceFactory`: `http`, `logger`, and
 * the aggregate device accessor.
 */
export interface HomekitServiceContext {
  http: HttpClient;
  logger: Logger;
  devices: AggregateDeviceSource;
  /** The persisted, per-device hidden flag; HomeKit exposure filters through it directly. */
  deviceVisibility: DeviceVisibility;
}

/**
 * Factory function type specifically for `HomekitService`: receives a single
 * {@link HomekitServiceContext} object rather than positional arguments.
 */
export type HomekitServiceFactory = (ctx: HomekitServiceContext) => HomekitService;

/**
 * Options for creating an automation engine; fields are optional with defaults derived
 * from environment variables.
 */
export interface EngineOptions {
  /** Directory containing automation files; each file default-exports an `Automation` subclass. */
  automationsDir: string;

  /**
   * Whether to scan subdirectories recursively for automation files.
   *
   * @default false
   */
  recursive?: boolean;

  /** Override the environment-derived config. */
  config?: Partial<Config>;

  /** Provide your own pino logger; otherwise one is created from the config log level. */
  logger?: Logger;

  /**
   * State manager options; state is always available in-memory regardless of persistence.
   */
  state?: StateManagerOptions;

  /**
   * Runtime options for the Zigbee2MQTT device registry; only relevant when
   * `DEVICE_REGISTRY_ENABLED=true`.
   */
  deviceRegistry?: {
    /** Human-readable name mappings. Used by `registry.getNiceName()`. */
    names?: DeviceNiceNames;
    /**
     * Whether to persist the device list and state on shutdown and restore on startup.
     *
     * @default false
     */
    persist?: boolean;
    /**
     * Path to the device registry JSON persistence file.
     * @default "./device-registry.json"
     */
    filePath?: string;
  };

  /**
   * Device state store options: whether each device's last-known state and its
   * observation are persisted and restored on startup. The store is a seed,
   * never an authority — a reported observation always wins.
   */
  deviceState?: DeviceStateStoreOptions;

  /**
   * Boolean `StateManager` keys to present as devices through the unified device source.
   *
   * @default []
   */
  stateToggles?: StateToggleConfig[];

  /**
   * Optional services to register with the engine. Well-known keys accept either
   * an instance or a `ServiceFactory`; additional services use any custom key.
   */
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

/**
 * A running automation engine. Returned by `createEngine()`.
 */
export interface Engine {
  /** Start the engine: connect to MQTT and register all automations. */
  start(): Promise<void>;

  /** Gracefully stop the engine: unregister automations, stop crons, disconnect MQTT. */
  stop(): Promise<void>;

  /** The resolved configuration. */
  readonly config: Config;

  /** The logger instance. */
  readonly logger: Logger;

  /**
   * A second pino instance that writes to stdout only, used solely by the event
   * stream's delivery path so its logging cannot feed the log buffer.
   */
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

  /**
   * The Zigbee2MQTT device registry.
   * `null` when `DEVICE_REGISTRY_ENABLED` is `false` (the default).
   */
  readonly deviceRegistry: DeviceRegistry | null;

  /**
   * The aggregate device accessor spanning every unified device source. Always
   * present — a disabled source is reported unavailable rather than `null`.
   */
  readonly devices: AggregateDeviceSource;

  /** User-defined rooms grouping devices across every unified device source. */
  readonly rooms: RoomManager;

  /** Named wall profiles for the full-bleed wall surface. */
  readonly walls: WallManager;

  /** The persisted, per-device hidden flag. */
  readonly deviceVisibility: DeviceVisibility;

  /**
   * The home-wide energy aggregator sampling the unified device sources. Started
   * after the device sources so its first sample observes a populated surface.
   */
  readonly energy: EnergyAggregator;
}

/**
 * Create and configure an automation engine; the main entry point for using the framework
 * as a package.
 */
export function createEngine(options: EngineOptions): Engine {
  // Load and merge config
  const envConfig = loadConfig();
  const config: Config = {
    ...envConfig,
    ...options.config,
    mqtt: {
      ...envConfig.mqtt,
      ...options.config?.mqtt,
    },
  };

  // Create log buffer for debug API
  const logBuffer = new LogBuffer(2500);

  // Create logger with multistream (stdout + log buffer)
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

  // A second instance, never a child of `logger`, so the delivery path cannot
  // feed back into the log category it delivers. Constructed unconditionally.
  const streamLogger = createStreamOnlyLogger(config.logLevel);

  // The realtime event stream's shared publish/subscribe hub.
  const eventBus = new EventBus();

  // Log category: relay every newly-stored entry.
  logBuffer.subscribe((entry) => {
    eventBus.emit({ category: "log", entry });
  });

  // Build every engine component in dependency order; the builder also installs
  // the event wiring those components own.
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

  // Readiness category: recomputed from MQTT connectivity and whether the
  // engine has finished starting, and emitted only when it actually changes.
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

  // Each teardown step is isolated: a failure in one step is logged but must
  // never prevent the remaining steps from running (e.g. a failed state save
  // must not stop MQTT from disconnecting or the HTTP port from closing).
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

      // Warn when the HTTP server is running without authentication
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

        // Mount routes from service plugins before the server starts listening.
        if (httpServer) {
          httpServer.mountServiceRoutes(serviceRegistry);
        }

        httpServer?.start();
        await stateManager.load();
        await deviceRegistry?.load();
        // Loaded after the device registry and before any source starts, so a
        // restored record is available to the first enumeration.
        await deviceStateStore.load();

        // Run onStart() lifecycle hooks for all registered ServicePlugins.
        //
        // The device-sources signal is created before the hooks so every plugin
        // context carries the same promise, and resolved right after the sources
        // start. It is deliberately never resolved when startup fails: a plugin
        // woken during a rollback could act on a surface that is being torn down,
        // and every consumer must bound its own wait anyway.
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

        // MQTT must be connected before device sources start: a source that
        // discovers components over MQTT publishes an RPC request through
        // MqttService, which is a no-op while disconnected.
        await mqtt.connect();

        // Started before automation discovery so no automation's onStart()
        // ever observes a partially constructed device surface.
        await deviceSources.start();

        // Every source has now started or failed to start, so a plugin awaiting
        // the phase signal may act on the device surface. Resolved before
        // automation discovery, so no consumer observes a half-built surface.
        resolveDeviceSourcesStarted();

        // Sampled only once the sources are running, so the first sample
        // observes the same device surface automations will.
        energyAggregator.start();

        // Bridge device changes onto the event stream's device categories.
        // Re-wired on every start() since `deviceSources.stop()` clears its listeners.
        wireDeviceEvents(deviceSources, eventBus, deviceStateStore);

        deviceRegistry?.start();
        const recursive = options.recursive ?? config.automations.recursive;
        await manager.discoverAndRegister(options.automationsDir, recursive);

        // Engine-ready phase: every device source has started and every automation
        // is registered. The hook is prompt-return, so a plugin waiting on external
        // enumeration schedules that wait and never delays engine readiness.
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
        // Best-effort cleanup of whatever was partially started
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
        // Always clear started, even if a step above threw, so the engine does
        // not remain permanently "started" after a partial teardown.
        started = false;
      }
      logger.info("Home Automation Engine stopped");
    },
  };
}
