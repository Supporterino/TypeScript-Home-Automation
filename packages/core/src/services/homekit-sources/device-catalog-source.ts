/**
 * The single {@link AccessorySource} `HomekitService` uses: a thin bridge from the
 * shared `AggregateDeviceSource` to HAP, keyed by `descriptor.qualifiedId`.
 *
 * Two sources feed it. The accessory catalog replays what was bridged last run, so a
 * cold start advertises the same accessory set — and therefore the same identifiers —
 * before any device has been enumerated. The aggregate then adds every currently
 * visible device.
 *
 * Reconciliation is additive: a device missing from one enumeration keeps its
 * accessory bridged with its last-known state, because a disappearance is usually
 * transient (a Zigbee2MQTT restart, an interrupted interview, an enumeration gap)
 * and unbridging destroys the user's room, scenes, and automations in the Home app.
 * An accessory is removed only on an explicit `DeviceVisibility` hide or catalog
 * retention pruning.
 */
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
  /**
   * `capabilityFingerprint()` of the last descriptor whose rebuild was refused for
   * mapping to no supported HomeKit service, or `null` when none was. A device that
   * stays unmappable is warned about once per distinct fingerprint rather than on
   * every state notification; a successful (re)build clears it.
   */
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
      // Hiding is an explicit removal: drop the catalog entry too, so a later
      // startup does not resurrect the accessory from it.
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

    // Catalog first: an accessory HomeKit has already seen must be bridged before
    // publication, even when no device source yields anything this run.
    this.restoreCatalogued();
    this.refresh();

    this.unsubscribeDevices = this.devices.subscribe((descriptor) => {
      if (!descriptor.hidden) this.addOrUpdate(descriptor);
      this.reconcileAdditions();
    });
    // A source can change its device set without announcing the individual
    // descriptors — a fresh `bridge/devices` payload, a removed group. That is
    // where a device that reappears after an absence becomes visible again, so
    // reconcile additively here instead of waiting for its first state event.
    this.unsubscribeSetChanged = this.devices.onDeviceSetChanged(() => {
      this.reconcileAdditions();
    });
    this.visibility.onChange(this.onVisibilityChange);
  }

  /**
   * Re-enumerate every visible device and add any accessory not already tracked.
   *
   * Additive only — it never removes, so an accessory survives an enumeration gap.
   * Callers use it to pick up devices whose inventory a device source populated
   * inside its own `start()`, before the aggregate subscribed and could deliver a
   * change notification.
   */
  refresh(): void {
    if (!this.sink) return;
    for (const descriptor of this.devices.listVisible()) {
      this.addOrUpdate(descriptor);
    }
  }

  /**
   * Unbridge a tracked accessory — the explicit removal path, used by a
   * `DeviceVisibility` hide and by catalog retention pruning. Removing it also
   * forgets the accessory, so a reappearance rebuilds it (with the catalogued or
   * derived UUID, which is stable either way).
   */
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

  // ---------------------------------------------------------------------------
  // Internal
  // ---------------------------------------------------------------------------

  private addOrUpdate(descriptor: DeviceDescriptor): void {
    if (!this.sink) return;

    const existing = this.accessories.get(descriptor.qualifiedId);
    if (existing) {
      // A live descriptor whose capabilities no longer match what the bridged
      // accessory was built from supersedes it: rebuild with the SAME UUID, so the
      // AID is unchanged and HomeKit sees a service change, not a new accessory.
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

  /**
   * Bridge every catalogued accessory that is not already tracked, without touching
   * the catalog: a restored entry was not observed this run, so its `lastSeenAt`
   * must not move. A hidden device is skipped — hiding is the explicit removal path.
   */
  private restoreCatalogued(): void {
    if (!this.sink || !this.catalog) return;

    for (const entry of this.catalog.entries()) {
      if (this.accessories.has(entry.qualifiedId)) continue;
      if (this.visibility.isHidden(entry.qualifiedId)) continue;
      // One unattachable entry must never abort preparation: it would leave the
      // source without subscriptions and the bridge frozen for the whole run.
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
      // A restored entry whose persisted capabilities map to no supported service is
      // the one way a catalogued accessory can still fail to appear. Identity itself
      // is safe — purge is disabled, so a later re-add reuses the AID — but this is
      // the loud case, not the quietest: warn rather than a contradictory debug pair.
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
   * Build and bridge one accessory, tracking it in this source.
   *
   * @param explicitUuid the catalogued UUID to reuse; omitted for a first-seen device.
   * @param observed whether this descriptor was enumerated this run. A restored entry
   * carries no state, so it is bridged without applying one and without advancing the
   * catalog; the first live descriptor does both.
   * @returns whether an accessory was bridged — false when its capabilities map to no
   * supported HomeKit service, so the restore path can distinguish the two cases.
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

  /**
   * Build one accessory, or `null` when its capabilities map to no supported
   * HomeKit service. Construction is separated from bridging so a replacement can be
   * built before the accessory it supersedes is unbridged.
   */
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
      // The catalog learns the UUID actually used, which is what keeps identity
      // frozen even if the seed derivation changes later.
      this.catalog?.record(descriptor, created.accessory.UUID);
    }

    this.logger.debug(
      { device: descriptor.qualifiedId, uuid: created.accessory.UUID, restored: !observed },
      "HomeKit accessory added",
    );
  }

  /**
   * Replace a bridged accessory whose device outgrew its persisted capabilities: the
   * same UUID is rebuilt with the live ones, so only the service set changes and the
   * identifier does not. The replacement is built first — a descriptor that no longer
   * maps to a supported accessory must never unbridge a working one, and is warned
   * about once per distinct capability set so a permanently unmappable device cannot
   * bury that warning under one line per state notification.
   *
   * @param fingerprint `capabilityFingerprint()` of the descriptor's capabilities.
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
   * Add every visible device that has no tracked accessory yet — a device that
   * reappears after an absence is re-added here, with the same UUID (and therefore
   * the same AID), without waiting for a further state event.
   *
   * Additive only: a tracked accessory whose device is absent stays bridged with
   * its last-known state. Removal is explicit — `DeviceVisibility` hide or pruning.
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

/**
 * The minimum descriptor needed to run the accessory factory for a catalogued entry:
 * the identity it was bridged under, its persisted capabilities, no state, and not
 * reachable. `observation` records the last time it was actually seen.
 */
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
