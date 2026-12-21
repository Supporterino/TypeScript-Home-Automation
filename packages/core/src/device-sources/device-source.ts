/** Source-agnostic device supplier: enumeration, command dispatch, and change subscription. */
import type { DeviceDescriptor } from "@ts-ha/shared";
import { formatQualifiedId } from "./qualified-id.js";

export type {
  DeviceDescriptor,
  DeviceObservation,
  ObservationMode,
} from "@ts-ha/shared";

/** Notified whenever a device's descriptor changes (state, reachability, or appearance/disappearance). */
export type DeviceChangeListener = (descriptor: DeviceDescriptor) => void;

/** The outcome of dispatching a command to a device through a `DeviceSource`. */
export type DeviceCommandOutcome =
  | { status: "ok" }
  | { status: "not_found" }
  | { status: "unavailable" }
  | { status: "invalid"; error: string };

/** Source-agnostic supplier of one device family: enumerate, command, subscribe, and report unavailability. */
export interface DeviceSource {
  /** Short, stable source id (e.g. "zigbee", "shelly"); never contains the qualified-id delimiter. */
  readonly id: string;

  /** Backing service present; `false` yields empty enumeration and unavailable commands without throwing; does not imply `start()` succeeded (`DeviceSourceStatus.started` reports separately). */
  readonly available: boolean;

  /** True once at least one authoritative enumeration completed this boot; guards destructive pruning because a not-yet-enumerated source may be transiently empty and its device-state records must not be pruned; omitted/undefined = not enumerated. */
  readonly hasEnumerated?: boolean;

  /** Begin producing devices: replay known inventory and subscribe to change/freshness mechanisms. */
  start(): Promise<void> | void;

  /** Release every listener, subscription, and timer created in `start()`. */
  stop(): Promise<void> | void;

  /** Enumerate every device currently known to this source; empty when unavailable. */
  list(): DeviceDescriptor[];

  /** Look up one device by its source-scoped device identifier (not the qualified id). */
  get(deviceId: string): DeviceDescriptor | undefined;

  /** Dispatch a command; an invalid command is rejected rather than thrown and must not reach the device transport. */
  command(deviceId: string, properties: Record<string, unknown>): Promise<DeviceCommandOutcome>;

  /** Subscribe to every device change this source produces; returns an unsubscribe function. */
  subscribe(listener: DeviceChangeListener): () => void;

  /** Subscribe to device-set changes arriving without a descriptor notification (removal or group-list change); returns unsubscribe; omitting is safe. */
  onDeviceSetChanged?(listener: () => void): () => void;
}

/** Build a descriptor's `qualifiedId` from the source's own `id` and a device id. */
export function qualifyDeviceId(sourceId: string, deviceId: string): string {
  return formatQualifiedId(sourceId, deviceId);
}
