import type { Hono } from "hono";
import type { Logger } from "pino";
import type { CoreContext, ServicePlugin } from "./service-plugin.js";

/** Per-plugin lifecycle timeout (ms), bounding a hanging plugin during startup/shutdown. */
const PLUGIN_LIFECYCLE_TIMEOUT_MS = 15_000;

/**
 * Key/value registry for optional services; `ServicePlugin` implementations receive
 * lifecycle hooks and can mount HTTP routes.
 */
export class ServiceRegistry {
  private readonly store: Map<string, unknown> = new Map();
  private logger: Logger | null = null;
  private readonly pluginLifecycleTimeoutMs: number;

  /**
   * @param pluginLifecycleTimeoutMs Per-plugin lifecycle timeout in ms; defaults to
   *   {@link PLUGIN_LIFECYCLE_TIMEOUT_MS} and is overridable mainly for tests.
   */
  constructor(pluginLifecycleTimeoutMs: number = PLUGIN_LIFECYCLE_TIMEOUT_MS) {
    this.pluginLifecycleTimeoutMs = pluginLifecycleTimeoutMs;
  }

  /** Attach a logger for lifecycle events; called by the engine after construction. */
  setLogger(logger: Logger): void {
    this.logger = logger;
  }

  /** Register a service under `key`, replacing any existing entry with the same key. */
  register<T>(key: string, service: T): void {
    this.store.set(key, service);
    this.logger?.debug({ key }, "Service registered");
  }

  /** Return the service registered under `key`, or `null` if absent. */
  get<T>(key: string): T | null {
    const val = this.store.get(key);
    return val !== undefined ? (val as T) : null;
  }

  /**
   * Return the service registered under `key`, or throw if absent.
   * @throws {Error} with a descriptive message if the service is not registered.
   */
  getOrThrow<T>(key: string): T {
    const val = this.store.get(key);
    if (val === undefined) {
      throw new Error(
        `Service "${key}" is not registered. Make sure it is passed via the services map in createEngine().`,
      );
    }
    return val as T;
  }

  /**
   * Call `fn` with the registered service, or return `undefined` if absent;
   * `await` the whole expression before applying `??` when async.
   */
  use<T, R>(key: string, fn: (service: T) => R): R | undefined {
    const val = this.store.get(key);
    if (val === undefined) return undefined;
    return fn(val as T);
  }

  /** Return `true` when a service is registered under `key`. */
  has(key: string): boolean {
    return this.store.has(key);
  }

  /** Return all registered service keys. */
  keys(): string[] {
    return [...this.store.keys()];
  }

  /**
   * Call `onStart` on registered plugins in insertion order, skipping non-plugins;
   * errors and timeouts are logged and isolated so later plugins still start.
   */
  async startAll(context: CoreContext): Promise<void> {
    for (const service of this.store.values()) {
      if (isPlugin(service) && service.onStart) {
        const pluginContext: CoreContext = {
          ...context,
          logger: context.logger.child({ service: service.serviceKey }),
        };
        try {
          this.logger?.info({ service: service.serviceKey }, "Starting service plugin");
          await this.withTimeout(
            service.onStart(pluginContext),
            this.pluginLifecycleTimeoutMs,
            `${service.serviceKey} onStart`,
          );
        } catch (err) {
          this.logger?.error({ err, service: service.serviceKey }, "Service plugin onStart failed");
        }
      }
    }
  }

  /**
   * Call `onEngineReady` on registered plugins in insertion order after device sources
   * start and automations register; prompt-return, with errors and timeouts isolated.
   */
  async notifyEngineReady(context: CoreContext): Promise<void> {
    for (const service of this.store.values()) {
      if (isPlugin(service) && service.onEngineReady) {
        const pluginContext: CoreContext = {
          ...context,
          logger: context.logger.child({ service: service.serviceKey }),
        };
        try {
          this.logger?.info(
            { service: service.serviceKey },
            "Notifying service plugin of engine readiness",
          );
          await this.withTimeout(
            service.onEngineReady(pluginContext),
            this.pluginLifecycleTimeoutMs,
            `${service.serviceKey} onEngineReady`,
          );
        } catch (err) {
          this.logger?.error(
            { err, service: service.serviceKey },
            "Service plugin onEngineReady failed",
          );
        }
      }
    }
  }

  /**
   * Call `onStop` on registered plugins in reverse (LIFO) registration order, skipping
   * non-plugins; errors and timeouts are logged and isolated so earlier plugins still stop.
   */
  async stopAll(): Promise<void> {
    for (const service of [...this.store.values()].reverse()) {
      if (isPlugin(service) && service.onStop) {
        try {
          this.logger?.info({ service: service.serviceKey }, "Stopping service plugin");
          await this.withTimeout(
            service.onStop(),
            this.pluginLifecycleTimeoutMs,
            `${service.serviceKey} onStop`,
          );
        } catch (err) {
          this.logger?.error({ err, service: service.serviceKey }, "Service plugin onStop failed");
        }
      }
    }
  }

  /**
   * Race a lifecycle promise against `ms`; on timeout log an error and resolve so the
   * registry continues with the next plugin instead of blocking indefinitely.
   */
  private async withTimeout(promise: Promise<void>, ms: number, label: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        this.logger?.error({ label, timeoutMs: ms }, "Service plugin lifecycle hook timed out");
        resolve();
      }, ms);
    });
    try {
      await Promise.race([promise, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Call `registerRoutes(app)` on registered plugins in insertion order once the HTTP
   * server is ready; errors are logged and isolated per plugin.
   */
  mountRoutes(app: Hono): void {
    for (const service of this.store.values()) {
      if (isPlugin(service) && service.registerRoutes) {
        try {
          service.registerRoutes(app);
        } catch (err) {
          this.logger?.error(
            { err, service: service.serviceKey },
            "Service plugin registerRoutes failed",
          );
        }
      }
    }
  }
}

/** Type guard: returns true when the value looks like a `ServicePlugin`. */
function isPlugin(service: unknown): service is ServicePlugin {
  return typeof service === "object" && service !== null && "serviceKey" in service;
}
