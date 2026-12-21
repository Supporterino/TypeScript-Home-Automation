import type { EventBus } from "../events/event-bus.js";
import type { AggregateDeviceSource } from "./aggregate.js";
import type { DeviceDescriptor } from "./device-source.js";
import type { DeviceStateStore } from "./device-state-store.js";
import { parseQualifiedId } from "./qualified-id.js";

/** Structural (non-reference) equality for state values, which are primitives or small plain objects. */
function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

/** State keys that changed or were removed between two observations. */
function diffState(
  previous: Record<string, unknown>,
  current: Record<string, unknown>,
): Record<string, unknown> {
  const changed: Record<string, unknown> = {};
  for (const key of Object.keys(current)) {
    if (!valuesEqual(previous[key], current[key])) changed[key] = current[key];
  }
  for (const key of Object.keys(previous)) {
    if (!(key in current)) changed[key] = undefined;
  }
  return changed;
}

/** Wire device changes onto `eventBus` and return an unsubscribe; first notification emits `device_appeared`, tracked ones emit `device_state`/`device_reachability`, and topology changes reconcile removals. */
export function wireDeviceEvents(
  devices: AggregateDeviceSource,
  eventBus: EventBus,
  deviceStateStore?: DeviceStateStore,
): () => void {
  const tracked: Map<string, DeviceDescriptor> = new Map();
  for (const descriptor of devices.list()) {
    tracked.set(descriptor.qualifiedId, descriptor);
  }

  /** Source ids already reconciled. */
  const reconciled: Set<string> = new Set();

  /** Source ids available and enumerated; pruning is gated on this because a source awaiting its retained list cannot authorize absence. */
  function readySourceIds(): Set<string> {
    return new Set(
      devices
        .sources()
        .filter((source) => source.available && source.hasEnumerated === true)
        .map((source) => source.id),
    );
  }

  /** Reconcile the store when a source newly becomes ready or on `force` (a payload may remove a device without a descriptor), passing only ready-now sources so unavailable ones keep records. */
  function reconcileReadySources(force: boolean): void {
    if (!deviceStateStore) return;

    const ready = readySourceIds();

    let newlyReady = false;
    for (const id of ready) {
      if (reconciled.has(id)) continue;
      reconciled.add(id);
      newlyReady = true;
    }

    if (newlyReady || force) {
      reconcileStore(deviceStateStore, devices, ready);
    }
  }

  /** Sweep devices that dropped out of enumeration and reconcile the store after every descriptor or device-set topology change. */
  function reconcileTopology(force: boolean): void {
    // Only an available, enumerated source can authoritatively report a removal; others may be transiently empty.
    const reportableSources = readySourceIds();
    const live = new Set(devices.list().map((d) => d.qualifiedId));
    for (const qualifiedId of Array.from(tracked.keys())) {
      if (live.has(qualifiedId)) continue;
      const source = sourceIdOf(qualifiedId);
      if (source === undefined || !reportableSources.has(source)) continue;
      tracked.delete(qualifiedId);
      // Prune the store record so the device cannot reappear after restart.
      deviceStateStore?.prune(qualifiedId);
      eventBus.emit({ category: "device_disappeared", qualifiedId });
    }

    reconcileReadySources(force);
  }

  // Reconcile at wiring time so a record removed while stopped is pruned once enumerated.
  reconcileTopology(false);

  const unsubscribeDescriptors = devices.subscribe((descriptor) => {
    const previous = tracked.get(descriptor.qualifiedId);
    tracked.set(descriptor.qualifiedId, descriptor);

    if (!previous) {
      eventBus.emit({ category: "device_appeared", device: descriptor });
    } else {
      if (previous.reachable !== descriptor.reachable) {
        eventBus.emit({
          category: "device_reachability",
          qualifiedId: descriptor.qualifiedId,
          reachable: descriptor.reachable,
        });
      }
      const changed = diffState(previous.state, descriptor.state);
      if (Object.keys(changed).length > 0) {
        eventBus.emit({
          category: "device_state",
          qualifiedId: descriptor.qualifiedId,
          properties: changed,
          observation: descriptor.observation,
        });
      }
    }

    // A retained payload changes the device set and readiness, so reconcile after every notification.
    reconcileTopology(false);
  });

  // Topology changes without a descriptor notification still prune and reconcile immediately.
  const unsubscribeSetChanges = devices.onDeviceSetChanged(() => reconcileTopology(true));

  return () => {
    unsubscribeDescriptors();
    unsubscribeSetChanges();
  };
}

/** Prune store records absent from live enumeration whose owning source is ready; unavailable, pending, or unparsable sources are kept. */
function reconcileStore(
  store: DeviceStateStore,
  devices: AggregateDeviceSource,
  readySourceIds: Set<string>,
): void {
  const live = new Set(devices.list().map((descriptor) => descriptor.qualifiedId));

  for (const qualifiedId of store.keys()) {
    if (live.has(qualifiedId)) continue;
    const source = sourceIdOf(qualifiedId);
    if (source !== undefined && readySourceIds.has(source)) {
      store.prune(qualifiedId);
    }
  }
}

/** The source id of a qualified device id, or `undefined` when it cannot be parsed. */
function sourceIdOf(qualifiedId: string): string | undefined {
  try {
    return parseQualifiedId(qualifiedId).source;
  } catch {
    return undefined;
  }
}
