import { describe, expect, it, mock } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ZigbeeDevice } from "@ts-ha/shared/types";
import pino from "pino";
import { Automation, type Trigger, type TriggerContext } from "../src/automation.js";
import { AutomationManager } from "../src/automation-manager.js";
import type { Config } from "../src/config.js";
import type { HttpClient } from "../src/http/http-client.js";
import type { HttpServer, WebhookHandler } from "../src/http/http-server.js";
import type { MqttMessageHandler, MqttService } from "../src/mqtt/mqtt-service.js";
import type { CronScheduler } from "../src/scheduling/cron-scheduler.js";
import { ServiceRegistry } from "../src/services/service-registry.js";
import type { StateChangeHandler, StateManager } from "../src/state/state-manager.js";
import type {
  DeviceAddedHandler,
  DeviceRegistry,
  DeviceRemovedHandler,
  DeviceStateChangeHandler,
} from "../src/zigbee/device-registry.js";

const logger = pino({ level: "silent" });

const config: Config = {
  mqtt: { host: "localhost", port: 1883 },
  zigbee2mqttPrefix: "zigbee2mqtt",
  logLevel: "info",
  state: { persist: false, filePath: "./state.json" },
  automations: { recursive: false },
  deviceRegistry: { enabled: true, persist: false, filePath: "./device-registry.json" },
  httpServer: { port: 0, token: "" },
  services: {},
};

class TestAutomation extends Automation {
  readonly name: string;
  readonly triggers: Trigger[];
  readonly onStopFn: () => Promise<void>;
  readonly executeFn = mock((_context: TriggerContext) => Promise.resolve());

  constructor(
    name: string,
    triggers: Trigger[] = [],
    onStopFn: () => Promise<void> = async () => {},
  ) {
    super();
    this.name = name;
    this.triggers = triggers;
    this.onStopFn = onStopFn;
  }

  async execute(context: TriggerContext): Promise<void> {
    return this.executeFn(context);
  }

  async onStop(): Promise<void> {
    await this.onStopFn();
  }
}

class HookA extends Automation {
  readonly name = "hook-a";
  readonly triggers: Trigger[] = [{ type: "webhook", path: "shared-path" }];
  async execute(): Promise<void> {}
}

class HookB extends Automation {
  readonly name = "hook-b";
  readonly triggers: Trigger[] = [{ type: "webhook", path: "shared-path" }];
  async execute(): Promise<void> {}
}

class RestartableAutomation extends Automation {
  static readonly started: RestartableAutomation[] = [];
  static readonly stopped: RestartableAutomation[] = [];
  readonly name = "restartable";
  readonly triggers: Trigger[] = [{ type: "mqtt", topic: "zigbee2mqtt/restartable" }];

  async execute(): Promise<void> {}

  async onStart(): Promise<void> {
    RestartableAutomation.started.push(this);
  }

  async onStop(): Promise<void> {
    RestartableAutomation.stopped.push(this);
  }
}

function createMocks() {
  const events: string[] = [];

  const subscribe = mock((_topic: string, _handler: MqttMessageHandler) => {});
  const unsubscribe = mock((_topic: string, _handler: MqttMessageHandler) => {
    events.push("unsubscribe");
  });
  const mqtt = { subscribe, unsubscribe } as unknown as MqttService;

  const schedule = mock((_id: string, _expr: string, _cb: () => void) => {});
  const removeByPrefix = mock((_prefix: string) => {
    events.push("removeByPrefix");
  });
  const cron = { schedule, removeByPrefix } as unknown as CronScheduler;

  const http = {} as HttpClient;

  const onChange = mock((_key: string, _handler: StateChangeHandler) => {});
  const offChange = mock((_key: string, _handler: StateChangeHandler) => {
    events.push("offChange");
  });
  const onAnyChange = mock((_handler: StateChangeHandler) => {});
  const offAnyChange = mock((_handler: StateChangeHandler) => {});
  const setInternal = mock((_key: string, _value: unknown) => {});
  const state = {
    onChange,
    offChange,
    onAnyChange,
    offAnyChange,
    setInternal,
  } as unknown as StateManager;

  const registerWebhook = mock((_path: string, _methods: string[], _handler: WebhookHandler) => {});
  const removeWebhook = mock((_path: string) => {
    events.push("removeWebhook");
  });
  const httpServer = { registerWebhook, removeWebhook } as unknown as HttpServer;

  const getDevice = mock((_friendlyName: string) => undefined);
  const onDeviceStateChange = mock(
    (_friendlyName: string, _handler: DeviceStateChangeHandler) => {},
  );
  const offDeviceStateChange = mock((_friendlyName: string, _handler: DeviceStateChangeHandler) => {
    events.push("offDeviceStateChange");
  });
  const onDeviceAdded = mock((_handler: DeviceAddedHandler) => {});
  const offDeviceAdded = mock((_handler: DeviceAddedHandler) => {
    events.push("offDeviceAdded");
  });
  const onDeviceRemoved = mock((_handler: DeviceRemovedHandler) => {});
  const offDeviceRemoved = mock((_handler: DeviceRemovedHandler) => {
    events.push("offDeviceRemoved");
  });
  const deviceRegistry = {
    getDevice,
    onDeviceStateChange,
    offDeviceStateChange,
    onDeviceAdded,
    offDeviceAdded,
    onDeviceRemoved,
    offDeviceRemoved,
  } as unknown as DeviceRegistry;

  const services = new ServiceRegistry();

  return {
    events,
    mqtt,
    subscribe,
    unsubscribe,
    cron,
    schedule,
    removeByPrefix,
    http,
    state,
    onChange,
    offChange,
    onAnyChange,
    offAnyChange,
    setInternal,
    httpServer,
    registerWebhook,
    removeWebhook,
    deviceRegistry,
    getDevice,
    onDeviceStateChange,
    offDeviceStateChange,
    onDeviceAdded,
    offDeviceAdded,
    onDeviceRemoved,
    offDeviceRemoved,
    services,
  };
}

function createManager(
  mocks: ReturnType<typeof createMocks>,
  options: { httpServer?: HttpServer | null; deviceRegistry?: DeviceRegistry | null } = {},
): AutomationManager {
  const httpServer = options.httpServer === undefined ? mocks.httpServer : options.httpServer;
  const deviceRegistry =
    options.deviceRegistry === undefined ? mocks.deviceRegistry : options.deviceRegistry;
  return new AutomationManager(
    mocks.mqtt,
    mocks.cron,
    mocks.http,
    mocks.state,
    httpServer,
    config,
    logger,
    mocks.services,
    deviceRegistry,
  );
}

describe("AutomationManager trigger teardown", () => {
  it("declares one cleanups map and none of the six parallel maps", async () => {
    // scenario: The six parallel teardown maps are absent
    const source = await readFile(
      resolve(import.meta.dir, "../src/automation-manager.ts"),
      "utf-8",
    );
    for (const old of [
      "mqttHandlers",
      "stateHandlers",
      "webhookPaths",
      "deviceStateHandlers",
      "deviceJoinedHandlers",
      "deviceLeftHandlers",
    ]) {
      expect(source).not.toContain(old);
    }
    expect(source).toMatch(
      /private\s+readonly\s+cleanups\s*:\s*Map<\s*Automation\s*,\s*\(\(\)\s*=>\s*void\)\[\]\s*>/,
    );
  });

  it("each wired trigger contributes one cleanup closure released with exact identity before onStop", async () => {
    // scenario: Each wired trigger contributes one cleanup closure
    // scenario: MQTT and state listeners are released with matching identity
    // scenario: Webhook routes are removed through the captured server
    // scenario: Device listeners are released with matching identity
    // scenario: Cron cleanup preserves job ids and prefix removal
    // scenario: Cleanups run before onStop exactly once
    const mocks = createMocks();
    const manager = createManager(mocks);

    const onStopFn = mock(async () => {
      mocks.events.push("onStop");
    });
    const auto = new TestAutomation(
      "all-triggers",
      [
        { type: "mqtt", topic: "zigbee2mqtt/sensor" },
        { type: "cron", expression: "0 7 * * *" },
        { type: "state", key: "night_mode" },
        { type: "webhook", path: "deploy", methods: ["POST"] },
        { type: "device_state", friendlyName: "bulb" },
        { type: "device_joined", friendlyName: "bulb" },
        { type: "device_left", friendlyName: "bulb" },
      ],
      onStopFn,
    );

    const cleanups = (manager as unknown as { cleanups: Map<Automation, (() => void)[]> }).cleanups;
    await manager.register(auto);
    const wiredCleanups = cleanups.get(auto);
    expect(wiredCleanups).toHaveLength(7);
    for (const cleanup of wiredCleanups ?? []) {
      expect(typeof cleanup).toBe("function");
    }
    await manager.stop("all-triggers");
    expect(cleanups.has(auto)).toBe(false);

    // MQTT: subscribed and unsubscribed with the exact same topic and handler.
    expect(mocks.subscribe).toHaveBeenCalledTimes(1);
    const subscribeCall = mocks.subscribe.mock.calls[0];
    expect(subscribeCall[0]).toBe("zigbee2mqtt/sensor");
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
    const unsubscribeCall = mocks.unsubscribe.mock.calls[0];
    expect(unsubscribeCall[0]).toBe("zigbee2mqtt/sensor");
    expect(unsubscribeCall[1]).toBe(subscribeCall[1]);

    // Cron: deterministic job id, removed by automation prefix.
    expect(mocks.schedule).toHaveBeenCalledTimes(1);
    const scheduleCall = mocks.schedule.mock.calls[0];
    // Job id embeds the trigger's declaration index; cron is the second trigger (index 1).
    expect(scheduleCall[0]).toBe("all-triggers:cron:1");
    expect(scheduleCall[1]).toBe("0 7 * * *");
    expect(mocks.removeByPrefix).toHaveBeenCalledTimes(1);
    expect(mocks.removeByPrefix).toHaveBeenCalledWith("all-triggers:");

    // State: offChange receives the exact registered handler identity.
    expect(mocks.onChange).toHaveBeenCalledTimes(1);
    const onChangeCall = mocks.onChange.mock.calls[0];
    expect(onChangeCall[0]).toBe("night_mode");
    expect(mocks.offChange).toHaveBeenCalledTimes(1);
    const offChangeCall = mocks.offChange.mock.calls[0];
    expect(offChangeCall[0]).toBe("night_mode");
    expect(offChangeCall[1]).toBe(onChangeCall[1]);

    // Webhook: registered and removed by the same path through the captured server.
    expect(mocks.registerWebhook).toHaveBeenCalledTimes(1);
    const registerWebhookCall = mocks.registerWebhook.mock.calls[0];
    expect(registerWebhookCall[0]).toBe("deploy");
    expect(registerWebhookCall[1]).toEqual(["POST"]);
    expect(typeof registerWebhookCall[2]).toBe("function");
    expect(mocks.removeWebhook).toHaveBeenCalledTimes(1);
    expect(mocks.removeWebhook).toHaveBeenCalledWith("deploy");

    // Device state: offDeviceStateChange receives friendlyName and exact handler identity.
    expect(mocks.onDeviceStateChange).toHaveBeenCalledTimes(1);
    const onDeviceStateCall = mocks.onDeviceStateChange.mock.calls[0];
    expect(onDeviceStateCall[0]).toBe("bulb");
    expect(mocks.offDeviceStateChange).toHaveBeenCalledTimes(1);
    const offDeviceStateCall = mocks.offDeviceStateChange.mock.calls[0];
    expect(offDeviceStateCall[0]).toBe("bulb");
    expect(offDeviceStateCall[1]).toBe(onDeviceStateCall[1]);

    // Device joined: exact handler identity.
    expect(mocks.onDeviceAdded).toHaveBeenCalledTimes(1);
    const onDeviceAddedCall = mocks.onDeviceAdded.mock.calls[0];
    expect(mocks.offDeviceAdded).toHaveBeenCalledTimes(1);
    const offDeviceAddedCall = mocks.offDeviceAdded.mock.calls[0];
    expect(offDeviceAddedCall[0]).toBe(onDeviceAddedCall[0]);

    // Device left: exact handler identity.
    expect(mocks.onDeviceRemoved).toHaveBeenCalledTimes(1);
    const onDeviceRemovedCall = mocks.onDeviceRemoved.mock.calls[0];
    expect(mocks.offDeviceRemoved).toHaveBeenCalledTimes(1);
    const offDeviceRemovedCall = mocks.offDeviceRemoved.mock.calls[0];
    expect(offDeviceRemovedCall[0]).toBe(onDeviceRemovedCall[0]);

    // Every cleanup runs before onStop, which runs exactly once.
    expect(onStopFn).toHaveBeenCalledTimes(1);
    const onStopIndex = mocks.events.indexOf("onStop");
    expect(onStopIndex).toBeGreaterThan(-1);
    for (const label of [
      "unsubscribe",
      "removeByPrefix",
      "offChange",
      "removeWebhook",
      "offDeviceStateChange",
      "offDeviceAdded",
      "offDeviceRemoved",
    ]) {
      const releaseIndex = mocks.events.indexOf(label);
      expect(releaseIndex).toBeGreaterThan(-1);
      expect(releaseIndex).toBeLessThan(onStopIndex);
    }
  });

  it("skipped triggers add no cleanup and stopAll performs no release calls when dependencies are null", async () => {
    // scenario: Skipped triggers contribute no teardown
    // scenario: A skipped trigger does not call a null dependency
    const mocks = createMocks();
    const manager = createManager(mocks, { httpServer: null, deviceRegistry: null });

    const onStopFn = mock(async () => {});
    const auto = new TestAutomation(
      "skipped",
      [
        { type: "webhook", path: "deploy" },
        { type: "device_state", friendlyName: "bulb" },
        { type: "device_joined" },
        { type: "device_left" },
      ],
      onStopFn,
    );

    await manager.register(auto);
    await manager.stopAll();

    expect(mocks.unsubscribe).not.toHaveBeenCalled();
    expect(mocks.removeByPrefix).not.toHaveBeenCalled();
    expect(mocks.offChange).not.toHaveBeenCalled();
    expect(mocks.offAnyChange).not.toHaveBeenCalled();
    expect(mocks.offDeviceStateChange).not.toHaveBeenCalled();
    expect(mocks.offDeviceAdded).not.toHaveBeenCalled();
    expect(mocks.offDeviceRemoved).not.toHaveBeenCalled();
    expect(mocks.removeWebhook).not.toHaveBeenCalled();
    expect(onStopFn).toHaveBeenCalledTimes(1);
  });

  it("an active record blocks start() with the existing conflict error while a stopped record does not claim a path", async () => {
    // scenario: Active automation's webhook path conflicts on start
    // scenario: A disabled record does not claim a path
    const mocks = createMocks();
    const manager = createManager(mocks);

    await manager.register(new HookA());
    await manager.stop("hook-a");
    expect(mocks.removeWebhook).toHaveBeenCalledWith("shared-path");

    await manager.register(new HookB());
    expect(mocks.registerWebhook).toHaveBeenCalledTimes(2);

    mocks.registerWebhook.mockClear();
    mocks.removeWebhook.mockClear();

    const blocked = await manager.start("hook-a");
    expect(blocked).toEqual({
      status: "error",
      message:
        'Cannot start automation "hook-a": webhook path "shared-path" is already claimed by automation "hook-b"',
    });
    expect(manager.getAutomation("hook-a")?.enabled).toBe(false);
    expect(mocks.registerWebhook).not.toHaveBeenCalled();
    expect(mocks.removeWebhook).not.toHaveBeenCalled();

    // Once B is stopped too, both records are disabled and A can claim the path again.
    await manager.stop("hook-b");
    const restarted = await manager.start("hook-a");
    expect(restarted).toEqual({ status: "started" });
    expect(manager.getAutomation("hook-a")?.enabled).toBe(true);
  });

  it("disable and enable cycles rewrite cleanups", async () => {
    // scenario: Disable and enable cycles rewrite cleanups
    RestartableAutomation.started.length = 0;
    RestartableAutomation.stopped.length = 0;
    const mocks = createMocks();
    const manager = createManager(mocks);
    const cleanups = (manager as unknown as { cleanups: Map<Automation, (() => void)[]> }).cleanups;

    const original = new RestartableAutomation();
    await manager.register(original);
    expect(mocks.subscribe).toHaveBeenCalledTimes(1);
    const firstHandler = mocks.subscribe.mock.calls[0]?.[1];
    expect(typeof firstHandler).toBe("function");
    expect(cleanups.get(original)).toHaveLength(1);

    expect(await manager.stop("restartable")).toBe("stopped");
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
    expect(mocks.unsubscribe.mock.calls[0]?.[1]).toBe(firstHandler);
    expect(cleanups.has(original)).toBe(false);
    expect(RestartableAutomation.stopped).toEqual([original]);

    expect(await manager.start("restartable")).toEqual({ status: "started" });
    expect(mocks.subscribe).toHaveBeenCalledTimes(2);
    const freshHandler = mocks.subscribe.mock.calls[1]?.[1];
    expect(typeof freshHandler).toBe("function");
    expect(freshHandler).not.toBe(firstHandler);
    const fresh = RestartableAutomation.started[1];
    expect(fresh).toBeInstanceOf(RestartableAutomation);
    expect(fresh).not.toBe(original);
    expect(fresh ? cleanups.get(fresh) : undefined).toHaveLength(1);

    expect(await manager.stop("restartable")).toBe("stopped");
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(2);
    expect(mocks.unsubscribe.mock.calls[1]?.[1]).toBe(freshHandler);
    expect(mocks.unsubscribe.mock.calls[1]?.[1]).not.toBe(firstHandler);
    expect(
      mocks.unsubscribe.mock.calls.filter(([, handler]) => handler === firstHandler),
    ).toHaveLength(1);
    expect(cleanups.has(original)).toBe(false);
    expect(fresh ? cleanups.has(fresh) : true).toBe(false);
    expect(RestartableAutomation.stopped).toEqual([original, fresh]);
  });

  it("identical declared webhook paths raise no conflict error when httpServer is null", async () => {
    // scenario: Conflict checking is inert without the HTTP server
    const mocks = createMocks();
    const manager = createManager(mocks, { httpServer: null, deviceRegistry: null });

    await manager.register(new HookA());
    await manager.stop("hook-a");
    await manager.register(new HookB());

    const result = await manager.start("hook-a");
    expect(result).toEqual({ status: "started" });
    expect(mocks.registerWebhook).not.toHaveBeenCalled();
    expect(mocks.removeWebhook).not.toHaveBeenCalled();
  });

  it("device_state handler resolves devices through the registry captured at wiring time", async () => {
    // scenario: Missing Dependencies Skip Wiring And Add No Cleanup
    const device: ZigbeeDevice = {
      ieee_address: "0xbulb",
      friendly_name: "bulb",
      type: "Router",
      supported: true,
      disabled: false,
      interview_state: "SUCCESSFUL",
      definition: null,
    };
    let capturedHandler: DeviceStateChangeHandler | undefined;
    const getDevice = mock((_friendlyName: string) => device);
    const registry = {
      getDevice,
      onDeviceStateChange: mock((_friendlyName: string, handler: DeviceStateChangeHandler) => {
        capturedHandler = handler;
      }),
      offDeviceStateChange: mock(() => {}),
      onDeviceAdded: mock(() => {}),
      offDeviceAdded: mock(() => {}),
      onDeviceRemoved: mock(() => {}),
      offDeviceRemoved: mock(() => {}),
    } as unknown as DeviceRegistry;
    const mocks = createMocks();
    const manager = createManager(mocks, { deviceRegistry: registry });
    const auto = new TestAutomation("captured-registry", [
      { type: "device_state", friendlyName: "bulb" },
    ]);

    await manager.register(auto);
    // Simulate the manager's field changing after wiring; the closure must keep the
    // non-null registry it captured when the trigger was registered.
    Reflect.set(manager, "deviceRegistry", null);
    capturedHandler?.({ state: "ON" }, undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(getDevice).toHaveBeenCalledWith("bulb");
    expect(auto.executeFn).toHaveBeenCalledTimes(1);
  });
});
