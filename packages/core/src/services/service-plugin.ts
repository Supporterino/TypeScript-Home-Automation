import type { Hono } from "hono";
import type { Logger } from "pino";
import type { HttpClient } from "../http/http-client.js";
import type { ExecutionRecorder } from "../observability/execution-recorder.js";
import type { DeviceRegistry } from "../zigbee/device-registry.js";

/** Minimal context provided to a `ServicePlugin` lifecycle hook. */
export interface CoreContext {
  /** The shared HTTP client for outbound requests. */
  http: HttpClient;
  /** A logger instance; each plugin receives its own child logger from the engine. */
  logger: Logger;
  /** The Zigbee2MQTT device registry, or `null` when `DEVICE_REGISTRY_ENABLED` is `false`. */
  deviceRegistry: DeviceRegistry | null;
  /** Records automation execution history and broadcasts completion to subscribers. */
  executionRecorder: ExecutionRecorder;
  /** Resolves once device sources started or failed (absent standalone); await before acting. */
  deviceSourcesStarted?: Promise<void>;
}

/**
 * Optional lifecycle interface for services registered with `ServiceRegistry`;
 * all methods are optional.
 */
export interface ServicePlugin {
  /** Unique string key identifying this service in the `ServiceRegistry`. */
  readonly serviceKey: string;

  /** Called once after state load and before MQTT connects. */
  onStart?(context: CoreContext): Promise<void>;

  /**
   * Called once per successful engine start, after device sources start and automations
   * register; prompt-return — schedule async waits and return, never gate readiness.
   */
  onEngineReady?(context: CoreContext): Promise<void>;

  /** Called during shutdown after automations stop and before MQTT disconnects. */
  onStop?(): Promise<void>;

  /** Called once when the HTTP server is available, before it starts listening. */
  registerRoutes?(app: Hono): void;
}
