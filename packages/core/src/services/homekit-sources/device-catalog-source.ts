import type { Logger } from "pino";
import type { AggregateDeviceSource } from "../../device-sources/aggregate.js";
import type { DeviceDescriptor } from "../../device-sources/device-source.js";
import type { DeviceVisibility } from "../../device-visibility.js";
import {
  type CatalogEntry,
  capabilityFingerprint,
  type HomekitAccessoryCatalog,
} from "../homekit-accessory-catalog.js";
import type { CreatedAccessory } from "../homekit-descriptor-factory.js";
import type { AccessorySink, AccessorySource } from "./accessory-source.js";

/** Factory signature for building a HomeKit accessory from a device descriptor. */
export type DescriptorAccessoryFactory = (
  descriptor: DeviceDescriptor,
  onSet: (properties: Record<string, unknown>) => void,
  onWarn?: (message: string, context: Record<string, unknown>) => void,
  /** The catalogued UUID to reuse; omitted for a first-seen device. */
  explicitUuid?: string,
) => CreatedAccessory | null;

/** A bridged accessory plus the capability fingerprint it was built from. */
interface TrackedAccessory {
  created: CreatedAccessory;
  /** `capabilityFingerprint()` of the capabilities this accessory's services came from. */
  capabilityFingerprint: string;
  /** Last unmappable descriptor fingerprint, warned once per fingerprint; a rebuild clears it. */
  refusedFingerprint: string | null;
}

export class DeviceCatalogSource implements AccessorySource {
  readonly name = "device-catalog";

  private sink: AccessorySink | null = null;
  /** Maps qualifiedId → bridged accessory (for state updates, rebuilds, and removal). */
  private readonly accessories: Map<string, TrackedAccessory> = new Map();
  private unsubscribeDevices: (() => void) | null = null;
  private unsubscribeSetChanged: (() => void) | null = null;
  private readonly onVisibilityChange = (change: {
    qualifiedId: string;
    hidden: boolean;
  }): void => {
    if (change.hidden) {
      // Hiding is explicit removal: drop the catalog entry too so restart cannot resurrect it.
      this.catalog?.remove(change.qualifiedId);
      this.remove(change.qualifiedId);
      return;
    }
    const descriptor = this.devices.get(change.qualifiedId);
    if (descriptor && !descriptor.hidden) this.addOrUpdate(descriptor);
  };

  constructor(
    private readonly devices: AggregateDeviceSource,
    private readonly visibility: DeviceVisibility,
    private readonly logger: Logger,
    private readonly createAccessory: DescriptorAccessoryFactory,
    private readonly catalog: HomekitAccessoryCatalog | null = null,
  ) {}

  start(sink: AccessorySink): void {
    this.sink = sink;

    // Catalog first: restore known accessories before publication, even with no live enumeration.
    // Hidden devices are skipped on restore and subscription; hiding drops the catalog entry.
    this.restoreCatalogued();
    this.refresh();

    this.unsubscribeDevices = this.devices.subscribe((descriptor) => {
      if (!descriptor.hidden) this.addOrUpdate(descriptor);
      this.reconcileAdditions();
    });
    // A source can change its device set without announcing descriptors (e.g. fresh
    // `bridge/devices`); reconcile additions so a reappearing device becomes visible.
    this.unsubscribeSetChanged = this.devices.onDeviceSetChanged(() => {
      this.reconcileAdditions();
    });
    this.visibility.onChange(this.onVisibilityChange);
  }

  /** Re-enumerate visible devices and add untracked ones; additive only, never removes. */
  refresh(): void {
    if (!this.sink) return;
    for (const descriptor of this.devices.listVisible()) {
      this.addOrUpdate(descriptor);
    }
  }

  /** Unbridge a tracked accessory (explicit hide or retention prune); a reappearance rebuilds it. */
  remove(qualifiedId: string): void {
    if (!this.sink) return;
    if (!this.accessories.has(qualifiedId)) return;
    this.sink.remove(qualifiedId);
    this.accessories.delete(qualifiedId);
    this.logger.debug({ device: qualifiedId }, "HomeKit accessory removed");
  }

  stop(): void {
    this.unsubscribeDevices?.();
    this.unsubscribeDevices = null;
    this.unsubscribeSetChanged?.();
    this.unsubscribeSetChanged = null;
    this.visibility.offChange(this.onVisibilityChange);
    this.accessories.clear();
    this.sink = null;
  }

  private addOrUpdate(descriptor: DeviceDescriptor): void {
    if (!this.sink) return;

    const existing = this.accessories.get(descriptor.qualifiedId);
    if (existing) {
      // Changed capabilities rebuild with the SAME UUID, so the AID is unchanged and HomeKit
      // sees a service change, not a new accessory.
      const fingerprint = capabilityFingerprint(descriptor.capabilities);
      if (existing.capabilityFingerprint !== fingerprint) {
        this.rebuild(descriptor, existing, fingerprint);
        return;
      }
      // Back in agreement with the bridged accessory: a later refusal is a new fact.
      existing.refusedFingerprint = null;
      try {
        existing.created.updateState(descriptor.state);
      } catch (err) {
        this.logger.error(
          { err, device: descriptor.qualifiedId },
          "Error updating HomeKit accessory state",
        );
      }
      this.catalog?.record(descriptor, existing.created.accessory.UUID);
      return;
    }

    this.addAccessory(descriptor, this.catalog?.get(descriptor.qualifiedId)?.uuid, true);
  }

  /** Bridge untracked catalogued entries without touching the catalog; hidden devices skipped. */
  private restoreCatalogued(): void {
    if (!this.sink || !this.catalog) return;

    for (const entry of this.catalog.entries()) {
      if (this.accessories.has(entry.qualifiedId)) continue;
      if (this.visibility.isHidden(entry.qualifiedId)) continue;
      // One unattachable entry must not abort preparation (no subscriptions, bridge frozen all run).
      let bridged: boolean;
      try {
        bridged = this.addAccessory(synthesiseRestoredDescriptor(entry), entry.uuid, false);
      } catch (err) {
        this.logger.error(
          { err, device: entry.qualifiedId, uuid: entry.uuid },
          "Failed to restore a HomeKit accessory from the catalog — skipping it",
        );
        continue;
      }
      // A restored entry mapping to no supported service is warned, not debugged; purge is
      // disabled, so a later re-add reuses the AID.
      if (!bridged) {
        this.logger.warn(
          { device: entry.qualifiedId, uuid: entry.uuid },
          "Catalogued HomeKit accessory could not be rebuilt — its persisted capabilities map to no supported HomeKit service",
        );
        continue;
      }
      this.logger.debug(
        { device: entry.qualifiedId, uuid: entry.uuid },
        "HomeKit accessory restored from the catalog",
      );
    }
  }

  /**
   * Build and bridge one accessory; `explicitUuid` reuses the catalog UUID. Returns false when
   * unsupported (restore warns); an unobserved restore applies no state and leaves the catalog.
   */
  private addAccessory(
    descriptor: DeviceDescriptor,
    explicitUuid: string | undefined,
    observed: boolean,
  ): boolean {
    const created = this.buildAccessory(descriptor, explicitUuid, observed);
    if (!created) return false;
    this.track(descriptor, created, observed);
    return true;
  }

  /** Build one accessory, or null when unsupported; built before the superseded one is unbridged. */
  private buildAccessory(
    descriptor: DeviceDescriptor,
    explicitUuid: string | undefined,
    observed: boolean,
  ): CreatedAccessory | null {
    if (!this.sink) return null;

    const created = this.createAccessory(
      descriptor,
      (properties) => {
        void this.devices.command(descriptor.qualifiedId, properties).catch((err: unknown) => {
          this.logger.error(
            { err, device: descriptor.qualifiedId },
            "Device command dispatch failed",
          );
        });
      },
      observed ? (message, context) => this.logger.warn(context, message) : undefined,
      explicitUuid,
    );

    if (!created) {
      this.logger.debug(
        { device: descriptor.qualifiedId },
        "Device has no supported HomeKit capability — skipping",
      );
      return null;
    }

    return created;
  }

  /** Track a built accessory and hand it to the sink, applying its state when observed. */
  private track(descriptor: DeviceDescriptor, created: CreatedAccessory, observed: boolean): void {
    if (!this.sink) return;

    this.accessories.set(descriptor.qualifiedId, {
      created,
      capabilityFingerprint: capabilityFingerprint(descriptor.capabilities),
      refusedFingerprint: null,
    });
    this.sink.add(descriptor.qualifiedId, created);

    if (observed) {
      try {
        created.updateState(descriptor.state);
      } catch (err) {
        this.logger.error(
          { err, device: descriptor.qualifiedId },
          "Error applying initial state to HomeKit accessory",
        );
      }
      // Record the UUID actually used so identity stays frozen even if seed derivation changes.
      this.catalog?.record(descriptor, created.accessory.UUID);
    }

    this.logger.debug(
      { device: descriptor.qualifiedId, uuid: created.accessory.UUID, restored: !observed },
      "HomeKit accessory added",
    );
  }

  /**
   * Rebuild with the same UUID so only the service set changes. An unmappable descriptor keeps
   * the existing accessory and warns once per fingerprint; the replacement builds first.
   */
  private rebuild(
    descriptor: DeviceDescriptor,
    existing: TrackedAccessory,
    fingerprint: string,
  ): void {
    const uuid = existing.created.accessory.UUID;
    const replacement = this.buildAccessory(descriptor, uuid, true);
    if (!replacement) {
      if (existing.refusedFingerprint !== fingerprint) {
        existing.refusedFingerprint = fingerprint;
        this.logger.warn(
          { device: descriptor.qualifiedId, uuid },
          "Live capabilities no longer map to a supported HomeKit accessory — keeping the existing accessory bridged",
        );
      }
      return;
    }

    this.sink?.remove(descriptor.qualifiedId);
    this.track(descriptor, replacement, true);

    this.logger.info(
      { device: descriptor.qualifiedId, uuid },
      "HomeKit accessory rebuilt for changed capabilities, keeping its UUID",
    );
  }

  /**
   * Add visible devices not yet tracked (additive only: absent devices stay bridged with their
   * last state; removal is explicit — hide or prune).
   */
  private reconcileAdditions(): void {
    if (!this.sink) return;
    for (const descriptor of this.devices.listVisible()) {
      if (!this.accessories.has(descriptor.qualifiedId)) {
        this.addOrUpdate(descriptor);
      }
    }
  }
}

/** Minimal descriptor for rebuilding a catalogued entry: identity, capabilities, no state. */
function synthesiseRestoredDescriptor(entry: CatalogEntry): DeviceDescriptor {
  return {
    source: entry.source,
    id: entry.id,
    qualifiedId: entry.qualifiedId,
    displayName: entry.displayName,
    state: {},
    capabilities: entry.capabilities,
    reachable: false,
    observation: { mode: "push", observedAt: entry.lastSeenAt },
    hidden: false,
  };
}
