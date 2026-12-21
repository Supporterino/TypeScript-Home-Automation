import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { AutomationRelationships, RequiredServiceStatus } from "@ts-ha/shared";
import type { Logger } from "pino";
import {
  Automation,
  type AutomationContext,
  type Trigger,
  type TriggerContext,
} from "./automation.js";
import type { Config } from "./config.js";
import type { HttpClient } from "./http/http-client.js";
import type { HttpServer } from "./http/http-server.js";
import type { MqttMessageHandler, MqttService } from "./mqtt/mqtt-service.js";
import { type ExecutionRecord, ExecutionRecorder } from "./observability/execution-recorder.js";
import { wireStateWriteAttribution } from "./observability/state-write-attribution.js";
import type { CronScheduler } from "./scheduling/cron-scheduler.js";
import type { ServiceRegistry } from "./services/service-registry.js";
import {
  INTERNAL_STATE_PREFIX,
  type StateChangeHandler,
  type StateManager,
} from "./state/state-manager.js";
import type {
  DeviceAddedHandler,
  DeviceRegistry,
  DeviceRemovedHandler,
  DeviceStateChangeHandler,
} from "./zigbee/device-registry.js";

/**
 * Reserved-namespace prefix for enabled preferences keyed by automation name;
 * not publicly writable — writes go through `setInternal`/`deleteInternal`.
 */
export const AUTOMATION_ENABLED_PREFIX = `${INTERNAL_STATE_PREFIX}automation-enabled:`;

/** Returns the reserved state key storing `name`'s enabled preference. */
export function automationEnabledKey(name: string): string {
  return `${AUTOMATION_ENABLED_PREFIX}${name}`;
}

/** Derive a device name from an MQTT trigger topic for relationship reporting. */
function stripZigbeeMqttPrefix(topic: string): string {
  const prefix = "zigbee2mqtt/";
  return topic.startsWith(prefix) ? topic.slice(prefix.length) : topic;
}

/** Result of a source-retrieval request, keyed by automation name only. */
export type AutomationSourceResult =
  | { status: "found"; source: string }
  | { status: "not_found" }
  | { status: "error"; message: string };

/** Result of a `start(name)` request. */
export type AutomationStartResult =
  | { status: "started" }
  | { status: "not_found" }
  | { status: "error"; message: string };

/** Result of a manual `triggerAutomation()` request. */
export type AutomationTriggerResult = "executed" | "not_found" | "disabled";

export type {
  AutomationRelationships,
  RequiredServiceStatus,
} from "@ts-ha/shared";

/**
 * A registered automation and its lifecycle state; `instance` is `null` while disabled —
 * a full stop, with `triggers`/`requiredServices` cached so it stays listable.
 */
interface AutomationRecord {
  name: string;
  /** Source file path, or `null` when registered directly without discovery. */
  filePath: string | null;
  /** Constructor used to build a fresh instance on `start()`. */
  ctor: new () => Automation;
  /** Live, wired instance, or `null` when disabled. */
  instance: Automation | null;
  /** Declared triggers, cached across disable/enable cycles. */
  triggers: Trigger[];
  /** Declared required service keys, cached across disable/enable cycles. */
  requiredServices: readonly string[];
}

/** Discovers, registers, and manages the lifecycle of automations and their triggers. */
export class AutomationManager {
  private records: AutomationRecord[] = [];
  /** Per-automation cleanup closures; run in registration order on teardown. */
  private readonly cleanups: Map<Automation, (() => void)[]> = new Map();

  /** Execution history, observed writes, and broadcasts, exposed via {@link getExecutionRecorder}. */
  private readonly executionRecorder: ExecutionRecorder;

  constructor(
    private readonly mqtt: MqttService,
    private readonly cron: CronScheduler,
    private readonly http: HttpClient,
    private readonly stateManager: StateManager,
    private readonly httpServer: HttpServer | null,
    private readonly config: Config,
    private readonly logger: Logger,
    private readonly services: ServiceRegistry,
    private readonly deviceRegistry: DeviceRegistry | null,
    executionRecorder?: ExecutionRecorder,
  ) {
    this.executionRecorder =
      executionRecorder ?? new ExecutionRecorder(logger.child({ service: "execution-recorder" }));
    // Attribute execute() state writes to the automation without changing StateManager.
    wireStateWriteAttribution(this.stateManager, this.executionRecorder);
  }

  /** Shared execution recorder, wired by the event stream and Prometheus counters. */
  getExecutionRecorder(): ExecutionRecorder {
    return this.executionRecorder;
  }

  /** Run `execute()` inside the execution context, recording its outcome. */
  private runExecution(automation: Automation, context: TriggerContext): Promise<void> {
    return this.executionRecorder.run(automation.name, context, () => automation.execute(context));
  }

  /**
   * Discover and register automations from `automationsDir`; disabled ones stay registered
   * with no triggers wired and no `onStart()` call.
   */
  async discoverAndRegister(automationsDir: string, recursive = false): Promise<void> {
    const absoluteDir = resolve(automationsDir);
    this.logger.info({ dir: absoluteDir, recursive }, "Discovering automations");

    let files: string[] = [];
    try {
      const entries = await readdir(absoluteDir, { recursive });
      files = entries.filter(
        (f) => (f.endsWith(".ts") || f.endsWith(".js")) && !f.endsWith(".d.ts"),
      );
    } catch (err) {
      this.logger.error({ err, dir: absoluteDir }, "Failed to read automations directory");
    }

    if (files.length === 0) {
      this.logger.warn({ dir: absoluteDir }, "No automation files found");
    }

    // Reap is skipped on an empty scan: it is indistinguishable from an unreadable directory.
    const discoveredNames = new Set<string>();

    for (const file of files) {
      const filePath = join(absoluteDir, file);
      try {
        const module = await import(filePath);
        const AutomationClass = module.default;

        if (
          !AutomationClass ||
          typeof AutomationClass !== "function" ||
          !(AutomationClass.prototype instanceof Automation)
        ) {
          this.logger.warn({ file }, "Skipping file - no valid Automation default export");
          continue;
        }

        const instance: Automation = new AutomationClass();

        if (this.records.some((r) => r.name === instance.name)) {
          this.logger.warn(
            { file, automation: instance.name },
            `Duplicate automation name "${instance.name}" — skipping`,
          );
          continue;
        }

        discoveredNames.add(instance.name);

        const enabled = this.stateManager.get<boolean>(automationEnabledKey(instance.name), true);
        if (enabled) {
          await this.register(instance, { filePath });
        } else {
          this.records.push({
            name: instance.name,
            filePath,
            ctor: AutomationClass,
            instance: null,
            triggers: instance.triggers,
            requiredServices: instance.requiredServices ?? [],
          });
          this.logger.info(
            { automation: instance.name },
            "Automation registered disabled per stored preference",
          );
        }
      } catch (err) {
        this.logger.error({ err, file }, "Failed to load automation");
      }
    }

    if (discoveredNames.size > 0) {
      this.reapStaleEnabledPreferences(discoveredNames);
    }

    this.logger.info(
      { count: this.records.filter((r) => r.instance).length },
      "Automations registered",
    );
  }

  /**
   * Discard enabled preferences of undiscovered automations (warning each); call only
   * after a non-empty discovery — an empty scan would re-enable everything.
   */
  private reapStaleEnabledPreferences(discoveredNames: Set<string>): void {
    const keys = this.stateManager.keysInternal(AUTOMATION_ENABLED_PREFIX);
    for (const key of keys) {
      const name = key.slice(AUTOMATION_ENABLED_PREFIX.length);
      if (!discoveredNames.has(name)) {
        this.stateManager.deleteInternal(key);
        this.logger.warn(
          { automation: name },
          "Discarding stale automation enabled preference — automation no longer discovered",
        );
      }
    }
  }

  /** Register an instance: inject, wire triggers, call `onStart`; replaces a disabled record. */
  async register(automation: Automation, options?: { filePath?: string }): Promise<void> {
    // Reject duplicate active names (cron job ID collision); a disabled record is not one.
    const existingIdx = this.records.findIndex((r) => r.name === automation.name);
    if (existingIdx !== -1 && this.records[existingIdx].instance) {
      throw new Error(
        `Duplicate automation name "${automation.name}". ` +
          `Each automation must have a unique name.`,
      );
    }

    automation._inject(this.buildContext(automation));

    this.validateRequiredServices(automation);

    const childLogger = this.logger.child({ automation: automation.name });

    try {
      await this.wireAndStart(automation);
    } catch (err) {
      childLogger.error({ err }, "Automation onStart failed — unregistering");
      if (existingIdx !== -1) this.records.splice(existingIdx, 1);
      return;
    }

    const filePath =
      options?.filePath ?? (existingIdx !== -1 ? this.records[existingIdx].filePath : null);
    const record: AutomationRecord = {
      name: automation.name,
      filePath,
      ctor: automation.constructor as new () => Automation,
      instance: automation,
      triggers: automation.triggers,
      requiredServices: automation.requiredServices ?? [],
    };

    if (existingIdx !== -1) {
      this.records[existingIdx] = record;
    } else {
      this.records.push(record);
    }

    childLogger.info("Automation registered");
  }

  /** Disable an automation: unwire, call `onStop()`, discard instance, persist disabled. */
  async stop(name: string): Promise<"stopped" | "not_found"> {
    const record = this.records.find((r) => r.name === name);
    if (!record) return "not_found";
    if (!record.instance) return "stopped"; // already disabled — no-op

    await this.unwireAndStop(record.instance);
    record.instance = null;
    this.stateManager.setInternal(automationEnabledKey(name), false);
    return "stopped";
  }

  /**
   * Re-enable a disabled automation, re-importing its source; a failed start unwinds
   * partial triggers and leaves it disabled.
   */
  async start(name: string): Promise<AutomationStartResult> {
    const record = this.records.find((r) => r.name === name);
    if (!record) return { status: "not_found" };
    if (record.instance) return { status: "started" }; // already enabled — no-op

    let ctor = record.ctor;
    if (record.filePath) {
      try {
        const cacheBustedUrl = `${pathToFileURL(record.filePath).href}?t=${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const module = await import(cacheBustedUrl);
        const AutomationClass = module.default;
        if (
          !AutomationClass ||
          typeof AutomationClass !== "function" ||
          !(AutomationClass.prototype instanceof Automation)
        ) {
          return {
            status: "error",
            message: `"${record.filePath}" no longer exports a valid Automation`,
          };
        }
        ctor = AutomationClass;
      } catch (err) {
        return {
          status: "error",
          message: `Failed to reload automation "${name}": ${(err as Error).message}`,
        };
      }
    }

    const instance = new ctor();
    instance._inject(this.buildContext(instance));

    try {
      this.validateRequiredServices(instance);
      this.assertNoWebhookConflict(instance);
    } catch (err) {
      return { status: "error", message: (err as Error).message };
    }

    try {
      await this.wireAndStart(instance);
    } catch (err) {
      // wireAndStart() has already unwound any partially wired triggers.
      return { status: "error", message: (err as Error).message };
    }

    record.instance = instance;
    record.ctor = ctor;
    record.triggers = instance.triggers;
    record.requiredServices = instance.requiredServices ?? [];
    this.stateManager.setInternal(automationEnabledKey(name), true);
    return { status: "started" };
  }

  /** Wire all declared triggers and call `onStart()`, unwinding on failure before rethrowing. */
  private async wireAndStart(automation: Automation): Promise<void> {
    const childLogger = this.logger.child({ automation: automation.name });

    const cleanups: (() => void)[] = [];

    for (let i = 0; i < automation.triggers.length; i++) {
      const trigger = automation.triggers[i];

      if (trigger.type === "mqtt") {
        const topic = trigger.topic;
        const handler: MqttMessageHandler = (topic, payload) => {
          if (trigger.filter && !trigger.filter(payload)) {
            return;
          }

          childLogger.info({ topic }, "MQTT trigger fired");
          this.runExecution(automation, { type: "mqtt", topic, payload }).catch((err) => {
            childLogger.error({ err, topic }, "Automation execution failed");
          });
        };

        this.mqtt.subscribe(topic, handler);
        cleanups.push(() => this.mqtt.unsubscribe(topic, handler));
        childLogger.debug({ topic: trigger.topic }, "Registered MQTT trigger");
      } else if (trigger.type === "cron") {
        const jobId = `${automation.name}:cron:${i}`;
        this.cron.schedule(jobId, trigger.expression, () => {
          childLogger.info({ expression: trigger.expression }, "Cron trigger fired");
          this.runExecution(automation, {
            type: "cron",
            expression: trigger.expression,
            firedAt: new Date(),
          }).catch((err) => {
            childLogger.error(
              { err, expression: trigger.expression },
              "Automation execution failed",
            );
          });
        });
        cleanups.push(() => this.cron.removeByPrefix(`${automation.name}:`));
        childLogger.debug({ expression: trigger.expression }, "Registered cron trigger");
      } else if (trigger.type === "state") {
        const key = trigger.key;
        const handler: StateChangeHandler = (key, newValue, oldValue) => {
          if (trigger.filter && !trigger.filter(newValue, oldValue)) {
            return;
          }

          childLogger.info({ key }, "State trigger fired");
          this.runExecution(automation, { type: "state", key, newValue, oldValue }).catch((err) => {
            childLogger.error({ err, key }, "Automation execution failed");
          });
        };

        this.stateManager.onChange(key, handler);
        cleanups.push(() => this.stateManager.offChange(key, handler));
        childLogger.debug({ key: trigger.key }, "Registered state trigger");
      } else if (trigger.type === "webhook") {
        if (!this.httpServer) {
          childLogger.warn(
            { path: trigger.path },
            "Webhook trigger ignored — HTTP server disabled (set HTTP_PORT to enable)",
          );
          continue;
        }

        const httpServer = this.httpServer;
        const path = trigger.path;
        const methods = trigger.methods ?? ["POST"];
        httpServer.registerWebhook(path, methods, (ctx) => {
          childLogger.info({ path: trigger.path, method: ctx.method }, "Webhook trigger fired");
          return this.runExecution(automation, {
            type: "webhook",
            path: trigger.path,
            method: ctx.method,
            headers: ctx.headers,
            query: ctx.query,
            body: ctx.body,
          }).catch((err) => {
            childLogger.error({ err, path: trigger.path }, "Automation execution failed");
          });
        });

        cleanups.push(() => httpServer.removeWebhook(path));
        childLogger.debug({ path: trigger.path, methods }, "Registered webhook trigger");
      } else if (trigger.type === "device_state") {
        if (!this.deviceRegistry) {
          childLogger.warn(
            { friendlyName: trigger.friendlyName },
            "device_state trigger ignored — device registry disabled (set DEVICE_REGISTRY_ENABLED=true to enable)",
          );
          continue;
        }

        const registry = this.deviceRegistry;
        const { friendlyName } = trigger;
        const handler: DeviceStateChangeHandler = (state, _prev) => {
          const device = registry.getDevice(friendlyName);
          if (!device) {
            childLogger.debug(
              { friendlyName },
              "device_state trigger fired but device not in registry — skipping",
            );
            return;
          }

          if (trigger.filter && !trigger.filter(state, device)) {
            return;
          }

          childLogger.info({ friendlyName }, "device_state trigger fired");
          this.runExecution(automation, {
            type: "device_state",
            friendlyName,
            state,
            device,
          }).catch((err) => {
            childLogger.error({ err, friendlyName }, "Automation execution failed");
          });
        };

        registry.onDeviceStateChange(friendlyName, handler);
        cleanups.push(() => registry.offDeviceStateChange(friendlyName, handler));
        childLogger.debug({ friendlyName }, "Registered device_state trigger");
      } else if (trigger.type === "device_joined") {
        if (!this.deviceRegistry) {
          childLogger.warn(
            { friendlyName: trigger.friendlyName ?? "*" },
            "device_joined trigger ignored — device registry disabled (set DEVICE_REGISTRY_ENABLED=true to enable)",
          );
          continue;
        }

        const registry = this.deviceRegistry;
        const handler: DeviceAddedHandler = (device) => {
          if (trigger.friendlyName && device.friendly_name !== trigger.friendlyName) {
            return;
          }

          childLogger.info({ friendlyName: device.friendly_name }, "device_joined trigger fired");
          this.runExecution(automation, { type: "device_joined", device }).catch((err) => {
            childLogger.error(
              { err, friendlyName: device.friendly_name },
              "Automation execution failed",
            );
          });
        };

        registry.onDeviceAdded(handler);
        cleanups.push(() => registry.offDeviceAdded(handler));
        childLogger.debug(
          { friendlyName: trigger.friendlyName ?? "*" },
          "Registered device_joined trigger",
        );
      } else if (trigger.type === "device_left") {
        if (!this.deviceRegistry) {
          childLogger.warn(
            { friendlyName: trigger.friendlyName ?? "*" },
            "device_left trigger ignored — device registry disabled (set DEVICE_REGISTRY_ENABLED=true to enable)",
          );
          continue;
        }

        const registry = this.deviceRegistry;
        const handler: DeviceRemovedHandler = (device) => {
          if (trigger.friendlyName && device.friendly_name !== trigger.friendlyName) {
            return;
          }

          childLogger.info({ friendlyName: device.friendly_name }, "device_left trigger fired");
          this.runExecution(automation, { type: "device_left", device }).catch((err) => {
            childLogger.error(
              { err, friendlyName: device.friendly_name },
              "Automation execution failed",
            );
          });
        };

        registry.onDeviceRemoved(handler);
        cleanups.push(() => registry.offDeviceRemoved(handler));
        childLogger.debug(
          { friendlyName: trigger.friendlyName ?? "*" },
          "Registered device_left trigger",
        );
      }
    }

    this.cleanups.set(automation, cleanups);

    try {
      await automation.onStart();
    } catch (err) {
      // Release everything just wired plus anything partial onStart() created, then rethrow.
      await this.unwireAndStop(automation);
      throw err;
    }
  }

  /** Deregister all triggers then invoke `onStop()` best-effort (errors swallowed). */
  private async unwireAndStop(automation: Automation): Promise<void> {
    const cleanups = this.cleanups.get(automation) ?? [];
    for (const cleanup of cleanups) {
      cleanup();
    }
    this.cleanups.delete(automation);

    try {
      await automation.onStop();
    } catch (err) {
      this.logger.error({ err, automation: automation.name }, "Automation onStop failed");
    }
  }

  /** Throw before wiring when a webhook path is already claimed by another active automation. */
  private assertNoWebhookConflict(automation: Automation): void {
    if (!this.httpServer) return;

    const claimedBy = new Map<string, string>();
    for (const record of this.records) {
      if (record.instance === null || record.name === automation.name) continue;
      for (const trigger of record.triggers) {
        if (trigger.type === "webhook") claimedBy.set(trigger.path, record.name);
      }
    }

    for (const trigger of automation.triggers) {
      if (trigger.type !== "webhook") continue;
      const owner = claimedBy.get(trigger.path);
      if (owner && owner !== automation.name) {
        throw new Error(
          `Cannot start automation "${automation.name}": webhook path "${trigger.path}" ` +
            `is already claimed by automation "${owner}"`,
        );
      }
    }
  }

  private validateRequiredServices(automation: Automation): void {
    if (!automation.requiredServices) return;
    for (const key of automation.requiredServices) {
      if (!this.services.has(key)) {
        throw new Error(
          `Automation "${automation.name}" requires service "${key}" but it is not registered. ` +
            `Pass it via the services map in createEngine().`,
        );
      }
    }
  }

  private buildContext(automation: Automation): AutomationContext {
    return {
      mqtt: this.mqtt,
      http: this.http,
      state: this.stateManager,
      logger: this.logger.child({ automation: automation.name }),
      config: this.config,
      deviceRegistry: this.deviceRegistry,
      services: this.services,
    };
  }

  /** Gracefully stop all automations: unwire triggers and invoke `onStop()` on each. */
  async stopAll(): Promise<void> {
    this.logger.info("Stopping all automations");

    for (const record of this.records) {
      if (record.instance) {
        await this.unwireAndStop(record.instance);
        record.instance = null;
      }
    }

    this.records = [];
    this.logger.info("All automations stopped");
  }

  /** List all registered automations with their trigger summaries. */
  listAutomations(): {
    name: string;
    enabled: boolean;
    triggers: { type: string; [key: string]: unknown }[];
  }[] {
    return this.records.map((record) => this.serializeAutomation(record));
  }

  /** Get details for one automation by name, or `null` if not found. */
  getAutomation(name: string): {
    name: string;
    enabled: boolean;
    triggers: { type: string; [key: string]: unknown }[];
  } | null {
    const record = this.records.find((r) => r.name === name);
    if (!record) return null;
    return this.serializeAutomation(record);
  }

  /**
   * Retained execution history, most recent first, or `null` for an unknown automation
   * (a known never-run automation returns `[]`).
   */
  getHistory(name: string): ExecutionRecord[] | null {
    const record = this.records.find((r) => r.name === name);
    if (!record) return null;
    return this.executionRecorder.getHistory(name);
  }

  /**
   * Declared and observed relationships, or `null` for an unknown automation; observed
   * writes are runtime attribution and grow only with use.
   */
  getRelationships(name: string): AutomationRelationships | null {
    const record = this.records.find((r) => r.name === name);
    if (!record) return null;

    const requiredServices: RequiredServiceStatus[] = record.requiredServices.map((key) => ({
      name: key,
      registered: this.services.has(key),
    }));

    const relatedDevices = new Set<string>();
    const watchedStateKeys = new Set<string>();
    for (const trigger of record.triggers) {
      if (trigger.type === "mqtt") {
        relatedDevices.add(stripZigbeeMqttPrefix(trigger.topic));
      } else if (trigger.type === "device_state") {
        relatedDevices.add(trigger.friendlyName);
      } else if (trigger.type === "device_joined" || trigger.type === "device_left") {
        if (trigger.friendlyName) relatedDevices.add(trigger.friendlyName);
      } else if (trigger.type === "state") {
        watchedStateKeys.add(trigger.key);
      }
    }

    const observedWrites = this.executionRecorder.getObservedWrites(name);

    return {
      declared: {
        requiredServices,
        relatedDevices: [...relatedDevices],
        watchedStateKeys: [...watchedStateKeys],
      },
      observed: {
        writtenStateKeys: observedWrites.keys,
        truncated: observedWrites.truncated,
      },
    };
  }

  /**
   * Current contents of `name`'s source file, addressed strictly by automation name
   * — a caller-supplied path is never accepted.
   */
  async getSource(name: string): Promise<AutomationSourceResult> {
    const record = this.records.find((r) => r.name === name);
    if (!record) return { status: "not_found" };
    if (!record.filePath) {
      return { status: "error", message: `Automation "${name}" has no associated source file` };
    }

    try {
      const source = await readFile(record.filePath, "utf-8");
      return { status: "found", source };
    } catch (err) {
      return {
        status: "error",
        message: `Failed to read source for automation "${name}": ${(err as Error).message}`,
      };
    }
  }

  /** Serialize an automation's triggers for the debug API. */
  private serializeAutomation(record: AutomationRecord): {
    name: string;
    enabled: boolean;
    triggers: { type: string; [key: string]: unknown }[];
  } {
    return {
      name: record.name,
      enabled: record.instance !== null,
      triggers: record.triggers.map((t) => {
        if (t.type === "mqtt") {
          return {
            type: "mqtt",
            topic: t.topic,
            hasFilter: !!t.filter,
            filterSource: t.filter?.toString(),
          };
        }
        if (t.type === "cron") {
          return { type: "cron", expression: t.expression };
        }
        if (t.type === "state") {
          return {
            type: "state",
            key: t.key,
            hasFilter: !!t.filter,
            filterSource: t.filter?.toString(),
          };
        }
        if (t.type === "webhook") {
          return { type: "webhook", path: t.path, methods: t.methods ?? ["POST"] };
        }
        if (t.type === "device_state") {
          return {
            type: "device_state",
            friendlyName: t.friendlyName,
            hasFilter: !!t.filter,
            filterSource: t.filter?.toString(),
          };
        }
        if (t.type === "device_joined") {
          return { type: "device_joined", friendlyName: t.friendlyName ?? "*" };
        }
        if (t.type === "device_left") {
          return { type: "device_left", friendlyName: t.friendlyName ?? "*" };
        }
        return { type: (t as { type: string }).type };
      }),
    };
  }

  /**
   * Manually trigger with a synthetic context; a disabled automation returns `"disabled"`,
   * distinct from `"not_found"` so "switched off" is distinguishable from "gone".
   */
  async triggerAutomation(name: string, context: TriggerContext): Promise<AutomationTriggerResult> {
    const record = this.records.find((r) => r.name === name);
    if (!record) return "not_found";
    if (!record.instance) return "disabled";

    this.logger.info({ automation: name, type: context.type }, "Manual trigger via debug API");
    try {
      await this.runExecution(record.instance, context);
    } catch (err) {
      this.logger.error({ err, automation: name, type: context.type }, "Manual trigger failed");
      throw err;
    }
    return "executed";
  }
}
