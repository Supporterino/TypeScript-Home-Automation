import type {
  BridgeEventPayload,
  ZigbeeDevice,
  ZigbeeGroup,
  ZigbeeGroupMember,
} from "@ts-ha/shared/types";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import type { MqttMessageHandler, MqttService } from "../mqtt/mqtt-service.js";
import { type JsonFileSnapshot, JsonFileStore } from "../state/json-persistence.js";
import { mapZ2MExposes } from "./z2m-mapper.js";

/**
 * Persistence options for `DeviceRegistry`: persist the device list and states as a
 * cold-start seed.
 */
export interface DeviceRegistryPersistenceOptions {
  /**
   * Persist the device list and state on shutdown and restore on startup.
   * @default true
   */
  persist?: boolean;

  /**
   * JSON file path used when `persist` is true.
   * @default "./device-registry.json"
   */
  filePath?: string;
}

export type DeviceStateChangeHandler = (
  state: Record<string, unknown>,
  prev: Record<string, unknown> | undefined,
) => void;

export type DeviceAddedHandler = (device: ZigbeeDevice) => void;
export type DeviceRemovedHandler = (device: ZigbeeDevice) => void;

/** Fired whenever a `bridge/groups` message changes the tracked group set. */
export type GroupsChangedHandler = () => void;

/**
 * Human-readable name mappings for Zigbee2MQTT devices: per-device overrides plus a
 * fallback transform.
 */
export interface DeviceNiceNames {
  /** Per-device overrides: `friendly_name` → display name. */
  devices?: Record<string, string>;

  /** Fallback transform applied when no per-device entry exists. */
  transform?: (friendlyName: string) => string;
}

/**
 * Discovers Zigbee2MQTT devices and tracks their state, subscribing to `bridge/devices`
 * and `bridge/event`; state updates merge onto the previously-known state.
 */
export class DeviceRegistry {
  /** Keyed by `friendly_name`. */
  private readonly devices: Map<string, ZigbeeDevice> = new Map();

  /** Last-known state per device, keyed by `friendly_name`. */
  private readonly deviceStates: Map<string, Record<string, unknown>> = new Map();

  /** Keyed by numeric group id. */
  private readonly groups: Map<number, ZigbeeGroup> = new Map();

  /** Handlers fired whenever a `bridge/groups` message changes the tracked set. */
  private readonly groupsChangedHandlers: Set<GroupsChangedHandler> = new Set();

  /** Handlers fired once per applied `bridge/devices` payload. */
  private readonly deviceListAppliedHandlers: Set<() => void> = new Set();

  /** Handlers fired once per applied `bridge/groups` payload. */
  private readonly groupListAppliedHandlers: Set<() => void> = new Set();

  /** Whether an authoritative `bridge/devices` array has arrived since `start()`. */
  private deviceListReceived = false;

  /** Whether an authoritative `bridge/groups` array has arrived since `start()`. */
  private groupListReceived = false;

  /** Per-device state change handlers. */
  private readonly stateHandlers: Map<string, Set<DeviceStateChangeHandler>> = new Map();

  /** Handlers fired when a device is added to the registry. */
  private readonly deviceAddedHandlers: Set<DeviceAddedHandler> = new Set();

  /** Handlers fired when a device is removed from the registry. */
  private readonly deviceRemovedHandlers: Set<DeviceRemovedHandler> = new Set();

  /** Active per-device MQTT handlers keyed by `friendly_name`, kept for unsubscribe. */
  private readonly mqttDeviceHandlers: Map<string, MqttMessageHandler> = new Map();

  /** Handler for the `bridge/devices` topic — stored for unsubscribe. */
  private bridgeDevicesHandler: MqttMessageHandler | null = null;

  /** Handler for the `bridge/groups` topic — stored for unsubscribe. */
  private bridgeGroupsHandler: MqttMessageHandler | null = null;

  /** Handler for the `bridge/event` topic — stored for unsubscribe. */
  private bridgeEventHandler: MqttMessageHandler | null = null;

  private readonly filePath: string;
  /**
   * Shared persistence helper owns timer/chain/atomic write/logs; explicit `save()` only,
   * with no local debounce/flush lifecycle.
   */
  private readonly persistence: JsonFileStore;

  /** Counts recorded by the last `serialize()`, reported on a successful write. */
  private lastPersistedCounts: { devices: number; states: number; groups: number } = {
    devices: 0,
    states: 0,
    groups: 0,
  };

  constructor(
    private readonly mqtt: MqttService,
    private readonly config: Config,
    private readonly logger: Logger,
    private readonly niceNames: DeviceNiceNames = {},
    persistenceOptions: DeviceRegistryPersistenceOptions = {},
  ) {
    this.filePath = persistenceOptions.filePath ?? "./device-registry.json";
    this.persistence = new JsonFileStore({
      logger,
      filePath: this.filePath,
      label: "device registry",
      persist: persistenceOptions.persist ?? true,
      serialize: () => this.serialize(),
      restore: (parsed, file) => this.restore(parsed, file),
      onPersisted: () => {
        const { devices, states, groups } = this.lastPersistedCounts;
        this.logger.info(
          { devices, states, groups, file: this.filePath },
          "Device registry persisted to disk",
        );
      },
      onPersistFailed: (err) => {
        this.logger.error({ err, file: this.filePath }, "Failed to persist device registry");
      },
    });
  }

  /**
   * Restore persisted devices, states, and groups (`.bak` recovery); load before `start()`
   * so the registry is seeded before MQTT subscriptions. Incoming MQTT data wins over it.
   */
  async load(): Promise<void> {
    await this.persistence.load();
  }

  /**
   * Load a snapshot: validate top-level field types first, then restore states → groups
   * → device metadata + subscriptions so handlers see restored state.
   */
  private restore(parsed: Record<string, unknown>, file: string): void {
    if (!isPlainObject(parsed)) {
      throw new Error("Device registry snapshot is not an object");
    }

    // Validate top-level types first: invalid snapshots throw to `.bak`, never half-applying.
    const states = snapshotObjectField(parsed.states, "states");
    const groups = snapshotArrayField(parsed.groups, "groups");
    const devices = snapshotObjectField(parsed.devices, "devices");

    // Malformed entries are skipped with a warning so one bad record keeps the rest.
    if (states !== undefined) {
      for (const [name, state] of Object.entries(states)) {
        if (!isPlainObject(state)) {
          this.logger.warn(
            { friendlyName: name },
            "Skipping malformed device state entry while restoring the device registry",
          );
          continue;
        }
        this.deviceStates.set(name, state);
      }
    }

    // A snapshot without `groups` loads empty; malformed members are skipped with a warning.
    if (groups !== undefined) {
      for (const candidate of groups) {
        if (!isPersistedGroup(candidate)) {
          this.logger.warn(
            { group: candidate },
            "Skipping malformed group entry while restoring the device registry",
          );
          continue;
        }
        const members: ZigbeeGroupMember[] = [];
        for (const member of candidate.members) {
          if (isPersistedGroupMember(member)) {
            members.push(member);
          } else {
            this.logger.warn(
              { groupId: candidate.id, member },
              "Skipping malformed group member while restoring the device registry",
            );
          }
        }
        this.groups.set(candidate.id, { ...candidate, members });
      }
    }

    // Coordinator is never persisted; guard anyway.
    if (devices !== undefined) {
      const prefix = this.config.zigbee2mqttPrefix;
      // Devices restore after states so immediate subscription handlers see restored state.
      for (const candidate of Object.values(devices)) {
        if (!isPersistedDevice(candidate)) {
          this.logger.warn(
            { device: candidate },
            "Skipping malformed device entry while restoring the device registry",
          );
          continue;
        }
        if (candidate.type === "Coordinator") continue;

        const device = candidate;
        const { friendly_name } = device;
        this.devices.set(friendly_name, device);

        const topic = `${prefix}/${friendly_name}`;
        const handler: MqttMessageHandler = (_topic, payload) => {
          this.handleDeviceState(friendly_name, payload);
        };
        // Register the handler before subscribing so a failed subscribe cannot leak it.
        this.mqttDeviceHandlers.set(friendly_name, handler);
        try {
          this.mqtt.subscribe(topic, handler);
        } catch (err) {
          this.mqttDeviceHandlers.delete(friendly_name);
          try {
            this.mqtt.unsubscribe(topic, handler);
          } catch (unsubscribeErr) {
            this.logger.warn(
              { err: unsubscribeErr, friendlyName: friendly_name },
              "Failed to unsubscribe after a failed restore subscription",
            );
          }
          // A subscribe failure is logged, not treated as snapshot corruption; keep the rest.
          this.logger.error(
            { err, friendlyName: friendly_name },
            "Failed to subscribe to restored device topic",
          );
        }
      }
    }

    this.logger.info(
      { devices: this.devices.size, states: this.deviceStates.size, file },
      "Device registry restored from disk",
    );
  }

  /** Persist the device list and state; called by the engine before `stop()` on shutdown. */
  async save(): Promise<void> {
    await this.persistence.save();
  }

  /** Build the snapshot the persistence helper writes, skipping unserializable entries. */
  private serialize(): JsonFileSnapshot {
    // Serialize each entry individually so one bad value cannot abort the save.
    const deviceEntries: [string, ZigbeeDevice][] = [];
    for (const [name, device] of this.devices) {
      try {
        JSON.stringify(device);
        deviceEntries.push([name, device]);
      } catch (err) {
        this.logger.warn(
          { err, friendlyName: name },
          "Skipping unserializable device while persisting the device registry",
        );
      }
    }
    // Object.fromEntries keeps a `__proto__` key an own data property.
    const devicesObj = Object.fromEntries(deviceEntries);

    const stateEntries: [string, Record<string, unknown>][] = [];
    for (const [name, state] of this.deviceStates) {
      try {
        JSON.stringify(state);
        stateEntries.push([name, state]);
      } catch (err) {
        this.logger.warn(
          { err, friendlyName: name },
          "Skipping unserializable device state while persisting the device registry",
        );
      }
    }
    const statesObj = Object.fromEntries(stateEntries);

    const groupsArr: ZigbeeGroup[] = [];
    for (const [id, group] of this.groups) {
      try {
        JSON.stringify(group);
        groupsArr.push(group);
      } catch (err) {
        this.logger.warn(
          { err, groupId: id },
          "Skipping unserializable group while persisting the device registry",
        );
      }
    }

    this.lastPersistedCounts = {
      devices: deviceEntries.length,
      states: stateEntries.length,
      groups: groupsArr.length,
    };

    const contents = JSON.stringify(
      { devices: devicesObj, states: statesObj, groups: groupsArr },
      null,
      2,
    );

    return {
      contents,
      count: deviceEntries.length + stateEntries.length + groupsArr.length,
    };
  }

  /**
   * Subscribe to `{zigbee2mqttPrefix}/bridge/*` membership topics using the configured
   * prefix; call after the MQTT client connects.
   */
  start(): void {
    const prefix = this.config.zigbee2mqttPrefix;

    this.bridgeDevicesHandler = (_topic, payload) => {
      this.handleBridgeDevices(payload as unknown as ZigbeeDevice[]);
    };
    this.mqtt.subscribe(`${prefix}/bridge/devices`, this.bridgeDevicesHandler);

    this.bridgeGroupsHandler = (_topic, payload) => {
      this.handleBridgeGroups(payload as unknown as ZigbeeGroup[]);
    };
    this.mqtt.subscribe(`${prefix}/bridge/groups`, this.bridgeGroupsHandler);

    this.bridgeEventHandler = (_topic, payload) => {
      this.handleBridgeEvent(payload as unknown as BridgeEventPayload);
    };
    this.mqtt.subscribe(`${prefix}/bridge/event`, this.bridgeEventHandler);

    this.logger.info("Device registry started");
  }

  /** Unsubscribe all topics and clear internal state. */
  stop(): void {
    const prefix = this.config.zigbee2mqttPrefix;

    if (this.bridgeDevicesHandler) {
      this.mqtt.unsubscribe(`${prefix}/bridge/devices`, this.bridgeDevicesHandler);
      this.bridgeDevicesHandler = null;
    }

    if (this.bridgeGroupsHandler) {
      this.mqtt.unsubscribe(`${prefix}/bridge/groups`, this.bridgeGroupsHandler);
      this.bridgeGroupsHandler = null;
    }

    if (this.bridgeEventHandler) {
      this.mqtt.unsubscribe(`${prefix}/bridge/event`, this.bridgeEventHandler);
      this.bridgeEventHandler = null;
    }

    for (const [friendlyName, handler] of this.mqttDeviceHandlers) {
      this.mqtt.unsubscribe(`${prefix}/${friendlyName}`, handler);
    }

    this.mqttDeviceHandlers.clear();
    this.devices.clear();
    this.deviceStates.clear();
    this.groups.clear();
    // A stopped registry is not authoritative; a later empty list is not a pre-stop enumeration.
    this.deviceListReceived = false;
    this.groupListReceived = false;

    this.logger.info("Device registry stopped");
  }

  /** Return all tracked non-coordinator devices. */
  getDevices(): ZigbeeDevice[] {
    return Array.from(this.devices.values());
  }

  /**
   * Whether an authoritative `bridge/devices` array has arrived since `start()`;
   * a restored snapshot is a seed, not an enumeration, so it does not set this.
   */
  get hasReceivedDeviceList(): boolean {
    return this.deviceListReceived;
  }

  /**
   * Whether an authoritative `bridge/groups` array has arrived since `start()`;
   * a restored snapshot is a seed, not an enumeration, so it does not set this.
   */
  get hasReceivedGroupList(): boolean {
    return this.groupListReceived;
  }

  /** Return a single device by `friendly_name`, or `undefined` if not found. */
  getDevice(friendlyName: string): ZigbeeDevice | undefined {
    return this.devices.get(friendlyName);
  }

  /** Return `true` if the named device is currently tracked. */
  hasDevice(friendlyName: string): boolean {
    return this.devices.has(friendlyName);
  }

  /** Return all tracked Zigbee groups. */
  getGroups(): ZigbeeGroup[] {
    return Array.from(this.groups.values());
  }

  /** Return a single group by its numeric id, or `undefined` if not tracked. */
  getGroup(id: number): ZigbeeGroup | undefined {
    return this.groups.get(id);
  }

  /** Register a handler that fires once per `bridge/groups` message that changes the set. */
  onGroupsChanged(handler: GroupsChangedHandler): void {
    this.groupsChangedHandlers.add(handler);
  }

  /** Remove a previously-registered groups-changed handler. */
  offGroupsChanged(handler: GroupsChangedHandler): void {
    this.groupsChangedHandlers.delete(handler);
  }

  /**
   * Register a handler that fires once per applied `bridge/devices` payload, after the
   * whole list (removals, additions, notifications) has been processed.
   */
  onDeviceListApplied(handler: () => void): void {
    this.deviceListAppliedHandlers.add(handler);
  }

  /** Remove a previously-registered device-list-applied handler. */
  offDeviceListApplied(handler: () => void): void {
    this.deviceListAppliedHandlers.delete(handler);
  }

  /**
   * Register a handler that fires once per applied `bridge/groups` payload, after the
   * tracked set is updated and groups-changed handlers have run.
   */
  onGroupListApplied(handler: () => void): void {
    this.groupListAppliedHandlers.add(handler);
  }

  /** Remove a previously-registered group-list-applied handler. */
  offGroupListApplied(handler: () => void): void {
    this.groupListAppliedHandlers.delete(handler);
  }

  /**
   * Return a display name (per-device entry, then transform, else raw name); works
   * before the device is seen on the network.
   */
  getNiceName(friendlyName: string): string {
    return (
      this.niceNames.devices?.[friendlyName] ??
      this.niceNames.transform?.(friendlyName) ??
      friendlyName
    );
  }

  /** Return the last-known merged state for a device, or `undefined` if none yet. */
  getDeviceState(friendlyName: string): Record<string, unknown> | undefined {
    return this.deviceStates.get(friendlyName);
  }

  /**
   * Register a handler fired on state change with the full merged state and previous
   * state.
   */
  onDeviceStateChange(friendlyName: string, handler: DeviceStateChangeHandler): void {
    let handlers = this.stateHandlers.get(friendlyName);
    if (!handlers) {
      handlers = new Set();
      this.stateHandlers.set(friendlyName, handlers);
    }
    handlers.add(handler);
  }

  /** Remove a previously-registered state change handler. */
  offDeviceStateChange(friendlyName: string, handler: DeviceStateChangeHandler): void {
    this.stateHandlers.get(friendlyName)?.delete(handler);
  }

  /** Register a handler called whenever a new device is added to the registry. */
  onDeviceAdded(handler: DeviceAddedHandler): void {
    this.deviceAddedHandlers.add(handler);
  }

  /** Remove a previously-registered device-added handler. */
  offDeviceAdded(handler: DeviceAddedHandler): void {
    this.deviceAddedHandlers.delete(handler);
  }

  /** Register a handler called whenever a device is removed from the registry. */
  onDeviceRemoved(handler: DeviceRemovedHandler): void {
    this.deviceRemovedHandlers.add(handler);
  }

  /** Remove a previously-registered device-removed handler. */
  offDeviceRemoved(handler: DeviceRemovedHandler): void {
    this.deviceRemovedHandlers.delete(handler);
  }

  /**
   * Map a device's raw Zigbee2MQTT `exposes` into the capability vocabulary, returning
   * a new object and leaving the input untouched.
   */
  private mapExposes(device: ZigbeeDevice): ZigbeeDevice {
    if (!device.definition) return device;
    return {
      ...device,
      definition: {
        ...device.definition,
        exposes: mapZ2MExposes(device.definition.exposes as unknown),
      },
    };
  }

  /**
   * Handle a `{prefix}/bridge/devices` payload: diff against the registry and subscribe
   * or unsubscribe per-device topics.
   */
  private handleBridgeDevices(incoming: ZigbeeDevice[]): void {
    if (!Array.isArray(incoming)) {
      this.logger.warn("bridge/devices payload is not an array — ignoring");
      return;
    }

    const incomingMap = new Map<string, ZigbeeDevice>();
    for (const device of incoming) {
      if (!device || typeof device !== "object" || typeof device.friendly_name !== "string") {
        continue;
      }
      if (device.type === "Coordinator") continue;
      incomingMap.set(device.friendly_name, this.mapExposes(device));
    }

    for (const [friendlyName, device] of this.devices) {
      if (!incomingMap.has(friendlyName)) {
        this.removeDevice(friendlyName, device);
      }
    }

    // Defer authoritative-list notifications until fully applied; partial enumeration would prune.
    const added: ZigbeeDevice[] = [];
    for (const [friendlyName, device] of incomingMap) {
      if (this.devices.has(friendlyName)) {
        this.devices.set(friendlyName, device);
      } else {
        this.addDevice(device);
        added.push(device);
      }
    }

    // An array — including an empty one — is the bridge's authoritative device list.
    this.deviceListReceived = true;

    for (const device of added) {
      this.fireDeviceAdded(device);
    }

    // Fired after the full list and its notifications so consumers see complete enumeration.
    for (const handler of this.deviceListAppliedHandlers) {
      try {
        handler();
      } catch (err) {
        this.logger.error({ err }, "Error in onDeviceListApplied handler");
      }
    }
  }

  /**
   * Handle a `{prefix}/bridge/groups` payload, diffing additions, updates, and removals.
   */
  private handleBridgeGroups(incoming: ZigbeeGroup[]): void {
    if (!Array.isArray(incoming)) {
      this.logger.warn("bridge/groups payload is not an array — ignoring");
      return;
    }

    // An array — including an empty one — is the bridge's authoritative group list.
    this.groupListReceived = true;

    const incomingMap = new Map<number, ZigbeeGroup>();
    for (const group of incoming) {
      if (
        !group ||
        typeof group !== "object" ||
        typeof group.id !== "number" ||
        typeof group.friendly_name !== "string"
      ) {
        this.logger.warn({ group }, "Malformed group entry — skipping");
        continue;
      }
      incomingMap.set(group.id, group);
    }

    let changed = false;

    for (const id of this.groups.keys()) {
      if (!incomingMap.has(id)) {
        this.groups.delete(id);
        changed = true;
      }
    }

    for (const [id, group] of incomingMap) {
      const existing = this.groups.get(id);
      if (!existing || JSON.stringify(existing) !== JSON.stringify(group)) {
        this.groups.set(id, group);
        changed = true;
      }
    }

    if (changed) {
      for (const handler of this.groupsChangedHandlers) {
        try {
          handler();
        } catch (err) {
          this.logger.error({ err }, "Error in onGroupsChanged handler");
        }
      }
    }

    // Fired per applied payload, even when unchanged: removes can come without descriptor events.
    for (const handler of this.groupListAppliedHandlers) {
      try {
        handler();
      } catch (err) {
        this.logger.error({ err }, "Error in onGroupListApplied handler");
      }
    }
  }

  /** Handle a `{prefix}/bridge/event`: on join or leave, request a fresh device list. */
  private handleBridgeEvent(event: BridgeEventPayload): void {
    if (!event || typeof event !== "object" || typeof event.type !== "string") {
      this.logger.warn("bridge/event payload is malformed — ignoring");
      return;
    }

    if (event.type === "device_joined" || event.type === "device_leave") {
      if (
        !event.data ||
        typeof event.data !== "object" ||
        typeof event.data.friendly_name !== "string"
      ) {
        this.logger.warn(
          { type: event.type },
          "bridge/event missing usable data.friendly_name — skipping",
        );
        return;
      }

      this.logger.info(
        { type: event.type, friendlyName: event.data.friendly_name },
        "Bridge device event — refreshing device list",
      );
      const prefix = this.config.zigbee2mqttPrefix;
      this.mqtt.publish(`${prefix}/bridge/request/devices`, {});
    }
  }

  /** Add a device: store metadata and subscribe to its topic; caller fires added listeners. */
  private addDevice(device: ZigbeeDevice): void {
    const { friendly_name } = device;
    const prefix = this.config.zigbee2mqttPrefix;

    this.devices.set(friendly_name, device);

    const handler: MqttMessageHandler = (_topic, payload) => {
      this.handleDeviceState(friendly_name, payload);
    };
    this.mqttDeviceHandlers.set(friendly_name, handler);
    this.mqtt.subscribe(`${prefix}/${friendly_name}`, handler);

    this.logger.debug({ friendlyName: friendly_name }, "Device added to registry");
  }

  /** Fire `onDeviceAdded` listeners for a device whose metadata is already registered. */
  private fireDeviceAdded(device: ZigbeeDevice): void {
    for (const cb of this.deviceAddedHandlers) {
      try {
        cb(device);
      } catch (err) {
        this.logger.error(
          { err, friendlyName: device.friendly_name },
          "Error in onDeviceAdded handler",
        );
      }
    }
  }

  /** Remove a device: clear its state, unsubscribe its topic, fire removed listeners. */
  private removeDevice(friendlyName: string, device: ZigbeeDevice): void {
    const prefix = this.config.zigbee2mqttPrefix;

    this.devices.delete(friendlyName);
    this.deviceStates.delete(friendlyName);

    const handler = this.mqttDeviceHandlers.get(friendlyName);
    if (handler) {
      this.mqtt.unsubscribe(`${prefix}/${friendlyName}`, handler);
      this.mqttDeviceHandlers.delete(friendlyName);
    }

    this.logger.debug({ friendlyName }, "Device removed from registry");

    for (const cb of this.deviceRemovedHandlers) {
      try {
        cb(device);
      } catch (err) {
        this.logger.error({ err, friendlyName }, "Error in onDeviceRemoved handler");
      }
    }
  }

  /** Merge an incoming state payload into the current state and notify handlers. */
  private handleDeviceState(friendlyName: string, payload: Record<string, unknown>): void {
    // Ignore non-object payloads (e.g. a bare availability string) to avoid corrupting the spread.
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      this.logger.debug({ friendlyName, payload }, "Ignoring non-object device state payload");
      return;
    }

    const prev = this.deviceStates.get(friendlyName);
    const next = { ...prev, ...payload };
    this.deviceStates.set(friendlyName, next);

    const handlers = this.stateHandlers.get(friendlyName);
    if (!handlers) return;

    for (const handler of handlers) {
      try {
        handler(next, prev);
      } catch (err) {
        this.logger.error({ err, friendlyName }, "Error in device state change handler");
      }
    }
  }
}

/** Structural guard for a JSON object read back from a snapshot. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Structural guard for a persisted device entry read back from disk. */
function isPersistedDevice(value: unknown): value is ZigbeeDevice {
  if (!isPlainObject(value)) return false;
  return typeof value.friendly_name === "string" && typeof value.ieee_address === "string";
}

/** Structural guard for a persisted group member read back from disk. */
function isPersistedGroupMember(value: unknown): value is ZigbeeGroupMember {
  if (!isPlainObject(value)) return false;
  return typeof value.ieee_address === "string" && typeof value.endpoint === "number";
}

/** A persisted group entry whose members have not been filtered yet. */
interface PersistedGroupCandidate {
  id: number;
  friendly_name: string;
  members: unknown[];
}

/**
 * Structural guard for a persisted group entry; members are filtered separately so one
 * malformed member cannot discard its group.
 */
function isPersistedGroup(value: unknown): value is PersistedGroupCandidate {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.id === "number" &&
    typeof value.friendly_name === "string" &&
    Array.isArray(value.members)
  );
}

/** Read an optional snapshot field as a plain object, throwing on a wrong type. */
function snapshotObjectField(value: unknown, field: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) {
    throw new Error(`Device registry snapshot has a malformed \`${field}\` field`);
  }
  return value;
}

/** Read an optional snapshot field as an array, throwing on a wrong type. */
function snapshotArrayField(value: unknown, field: string): unknown[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(`Device registry snapshot has a malformed \`${field}\` field`);
  }
  return value;
}
