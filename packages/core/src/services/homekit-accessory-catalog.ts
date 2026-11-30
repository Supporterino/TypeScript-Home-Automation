/**
 * Durable accessory identity for the HomeKit bridge: a small JSON catalog in the
 * configured `persistPath` recording, per bridged accessory, the device it belongs
 * to, the capabilities it was built from, and the UUID it was created with.
 *
 * The catalog exists because a HomeKit controller identifies an accessory by its
 * bridge pairing and `aid`: an accessory that comes back with a different `aid` is
 * a new accessory, and its room, scenes, and automations are lost. Seeding the
 * bridge from this catalog before publication keeps the accessory set — and
 * therefore the identifiers — stable across a cold start with no live enumeration,
 * and reusing the persisted UUID freezes identity even if seed derivation changes.
 */
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Capability, CapabilityValueType } from "@ts-ha/shared";
import type { Logger } from "pino";
import type { DeviceSourceStatus } from "../device-sources/aggregate.js";
import type { DeviceDescriptor } from "../device-sources/device-source.js";
import { readJsonWithBackup, writeJsonAtomically } from "../state/json-persistence.js";

/** File name of the accessory catalog inside the bridge's `persistPath`. */
export const ACCESSORY_CATALOG_FILE_NAME = "accessory-catalog.json";

/** On-disk schema version, so a future incompatible shape can be migrated. */
const CATALOG_VERSION = 1;

/** Coalescing window for a debounced catalog write. */
const DEFAULT_DEBOUNCE_MS = 1000;

/**
 * Granularity, in ms, at which an observation alone refreshes the persisted
 * `lastSeenAt`. Device state can change many times a second; rewriting the whole
 * catalog at that rate would be pointless wear, and retention is measured in days.
 * Structural changes (a new or rebuilt accessory, a rename, a removal) always write.
 */
const LAST_SEEN_PERSIST_INTERVAL_MS = 60 * 60 * 1000;

const MS_PER_DAY = 86_400_000;

/**
 * The UUID shape `hap-nodejs` accepts (`uuid.isValid`): 8-4-4-4-12 hex. Kept as a
 * local pattern because importing `hap-nodejs` here would defeat the service's lazy
 * load of that native module.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CAPABILITY_VALUE_TYPES: readonly CapabilityValueType[] = [
  "boolean",
  "numeric",
  "enum",
  "text",
  "composite",
  "list",
  "unknown",
];

/**
 * One catalogued accessory: everything needed to rebuild the same HAP accessory
 * with the same identity. `capabilities` is persisted in full — rather than a
 * derived summary — so the restore path and the live path call the same factory.
 */
export interface CatalogEntry {
  /** The device's qualified identifier; the catalog's key. */
  qualifiedId: string;
  /** The device source that yields this device. */
  source: string;
  /** The device's stable identity within its source. */
  id: string;
  /** Display name at the time of the last observation. */
  displayName: string;
  /** The capability schema the accessory was built from. */
  capabilities: Capability[];
  /** The UUID the accessory was created with; frozen for the life of the entry. */
  uuid: string;
  /** Epoch milliseconds at which the device was last observed this run or earlier. */
  lastSeenAt: number;
}

/** The outcome of {@link HomekitAccessoryCatalog.record}. */
export interface CatalogRecordResult {
  /** The UUID persisted for the device — the existing one when already catalogued. */
  uuid: string;
  /** Whether this call created the entry. */
  isNew: boolean;
  /** Whether the incoming capabilities differ from the persisted ones. */
  capabilitiesChanged: boolean;
}

/** Options for {@link HomekitAccessoryCatalog}. */
export interface HomekitAccessoryCatalogOptions {
  /**
   * Milliseconds a catalog write is coalesced for before it reaches disk; `0`
   * writes on the next tick.
   *
   * @default 1000
   */
  debounceMs?: number;
}

/** Inputs to a retention prune pass. */
export interface PruneRequest {
  /**
   * Every registered source's availability, start status, and enumeration readiness
   * this run.
   */
  sources: readonly DeviceSourceStatus[];
  /** Qualified ids present in the current total enumeration. */
  enumeratedIds: ReadonlySet<string>;
  /** Epoch milliseconds of the prune pass. */
  now: number;
  /** Absence window in days; `0` (or less) disables pruning. */
  retentionDays: number;
}

/**
 * The persisted accessory catalog: an in-memory map of {@link CatalogEntry} with a
 * debounced, atomically-written JSON file behind it.
 */
export class HomekitAccessoryCatalog {
  private readonly byQualifiedId: Map<string, CatalogEntry> = new Map();

  /** `lastSeenAt` as last written to disk, so an observation alone does not rewrite. */
  private readonly persistedLastSeenAt: Map<string, number> = new Map();

  private readonly debounceMs: number;

  /** Pending coalesced-save timer, or `null` when no save is scheduled. */
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  /** Chains every write so overlapping calls never race on the same file. */
  private saveChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly logger: Logger,
    private readonly filePath: string,
    options: HomekitAccessoryCatalogOptions = {},
  ) {
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  // ---------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------

  /**
   * Load the catalog from disk, recovering from the `.bak` backup when the primary
   * file is missing or unreadable. A corrupt file never fails startup: it falls back
   * to the backup and then to an empty catalog.
   */
  async load(): Promise<void> {
    await readJsonWithBackup(
      this.filePath,
      this.logger,
      "HomeKit accessory catalog",
      (parsed, file) => this.restore(parsed, file),
    );
  }

  /**
   * Schedule a debounced write. Repeated calls inside one window coalesce, so a
   * burst of device changes produces one write.
   */
  save(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.write();
    }, this.debounceMs);
    // A pending write must never keep the process alive on its own; the bridge's
    // shutdown path calls `flush()` explicitly.
    this.flushTimer.unref?.();
  }

  /**
   * Cancel any pending write and write immediately, awaited — called on shutdown so
   * changes inside the current debounce window are not lost.
   */
  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    await this.write();
  }

  // ---------------------------------------------------------------------------
  // Read access
  // ---------------------------------------------------------------------------

  /** Every catalogued entry, in insertion order. */
  entries(): CatalogEntry[] {
    return [...this.byQualifiedId.values()];
  }

  /** The entry for `qualifiedId`, or `undefined` when the device is not catalogued. */
  get(qualifiedId: string): CatalogEntry | undefined {
    return this.byQualifiedId.get(qualifiedId);
  }

  /** Whether `qualifiedId` is catalogued. */
  has(qualifiedId: string): boolean {
    return this.byQualifiedId.has(qualifiedId);
  }

  // ---------------------------------------------------------------------------
  // Mutation
  // ---------------------------------------------------------------------------

  /**
   * Record a device as observed, with the UUID its accessory was actually created
   * with. An existing entry keeps its UUID — identity is frozen — while its display
   * name, capabilities, and `lastSeenAt` are refreshed.
   *
   * @returns the UUID in force and whether the capability fingerprint changed.
   */
  record(descriptor: DeviceDescriptor, uuid: string): CatalogRecordResult {
    const existing = this.byQualifiedId.get(descriptor.qualifiedId);
    const now = Date.now();

    if (!existing) {
      this.byQualifiedId.set(descriptor.qualifiedId, {
        qualifiedId: descriptor.qualifiedId,
        source: descriptor.source,
        id: descriptor.id,
        displayName: descriptor.displayName,
        capabilities: descriptor.capabilities,
        uuid,
        lastSeenAt: now,
      });
      this.save();
      return { uuid, isNew: true, capabilitiesChanged: false };
    }

    const capabilitiesChanged =
      capabilityFingerprint(existing.capabilities) !==
      capabilityFingerprint(descriptor.capabilities);
    const renamed = existing.displayName !== descriptor.displayName;

    if (capabilitiesChanged) existing.capabilities = descriptor.capabilities;
    existing.displayName = descriptor.displayName;
    existing.lastSeenAt = now;

    if (capabilitiesChanged || renamed) {
      this.save();
    } else {
      this.saveObservation(existing);
    }

    return { uuid: existing.uuid, isNew: false, capabilitiesChanged };
  }

  /**
   * Advance an entry's `lastSeenAt` without touching its identity, for a device
   * whose accessory is already bridged.
   */
  touch(qualifiedId: string): void {
    const entry = this.byQualifiedId.get(qualifiedId);
    if (!entry) return;
    entry.lastSeenAt = Date.now();
    this.saveObservation(entry);
  }

  /**
   * Drop an entry outright — the explicit removal path (a device hidden through
   * `DeviceVisibility`), so a later startup does not resurrect the accessory.
   *
   * @returns whether the entry existed.
   */
  remove(qualifiedId: string): boolean {
    if (!this.byQualifiedId.delete(qualifiedId)) return false;
    this.persistedLastSeenAt.delete(qualifiedId);
    this.save();
    return true;
  }

  /**
   * Drop every entry that is confirmed absent and aged out: its source is available,
   * started this run, and has enumerated, the device is missing from the current total
   * enumeration, and it has not been observed for longer than `retentionDays`.
   * Entries from an unavailable, unstarted, or not-yet-enumerated source are never
   * pruned, since their absence is not evidence of anything.
   *
   * @returns the pruned entries, so the caller can unbridge their accessories.
   */
  prune({ sources, enumeratedIds, now, retentionDays }: PruneRequest): CatalogEntry[] {
    if (retentionDays <= 0) return [];

    const statusById = new Map(sources.map((status) => [status.id, status]));
    const retentionMs = retentionDays * MS_PER_DAY;
    const pruned: CatalogEntry[] = [];

    for (const entry of this.byQualifiedId.values()) {
      const status = statusById.get(entry.source);
      if (!status?.available || !status.started || !status.hasEnumerated) continue;
      if (enumeratedIds.has(entry.qualifiedId)) continue;
      if (now - entry.lastSeenAt <= retentionMs) continue;
      pruned.push(entry);
    }

    if (pruned.length === 0) return pruned;

    for (const entry of pruned) {
      this.byQualifiedId.delete(entry.qualifiedId);
      this.persistedLastSeenAt.delete(entry.qualifiedId);
    }
    this.save();
    return pruned;
  }

  // ---------------------------------------------------------------------------
  // Internal
  // ---------------------------------------------------------------------------

  /**
   * Load a parsed catalog: entries are validated individually, so one hand-edited
   * or truncated record cannot discard the rest. A structurally invalid file throws,
   * which is what makes `readJsonWithBackup` retry with the `.bak` copy.
   */
  private restore(parsed: Record<string, unknown>, file: string): void {
    if (!isPlainObject(parsed)) {
      throw new Error("HomeKit accessory catalog is not an object");
    }
    const entries = parsed.entries;
    if (!Array.isArray(entries)) {
      throw new Error("HomeKit accessory catalog has a malformed `entries` field");
    }

    let dropped = 0;
    let collisions = 0;
    // Deterministic duplicate handling: the first entry in file order keeps a UUID,
    // because replaying a different accessory under a bridged UUID would steal its
    // identity (and therefore its AID) from the one HomeKit already knows.
    const uuidOwners = new Map<string, string>();
    for (const candidate of entries) {
      if (!isCatalogEntry(candidate)) {
        dropped += 1;
        continue;
      }
      const owner = uuidOwners.get(candidate.uuid);
      if (owner !== undefined) {
        collisions += 1;
        this.logger.warn(
          { uuid: candidate.uuid, kept: owner, skipped: candidate.qualifiedId, file },
          "HomeKit accessory catalog has a duplicate UUID — keeping the first entry",
        );
        continue;
      }
      uuidOwners.set(candidate.uuid, candidate.qualifiedId);
      this.byQualifiedId.set(candidate.qualifiedId, {
        qualifiedId: candidate.qualifiedId,
        source: candidate.source,
        id: candidate.id,
        displayName: candidate.displayName,
        capabilities: candidate.capabilities,
        uuid: candidate.uuid,
        lastSeenAt: candidate.lastSeenAt,
      });
      this.persistedLastSeenAt.set(candidate.qualifiedId, candidate.lastSeenAt);
    }

    if (dropped > 0) {
      this.logger.warn(
        { dropped, file },
        "Skipping malformed HomeKit accessory catalog entries — starting without them",
      );
    }
    if (collisions > 0) {
      this.logger.warn(
        { collisions, file },
        "Skipping duplicate HomeKit accessory catalog UUIDs — keeping the first entry of each",
      );
    }
    this.logger.info(
      { entries: this.byQualifiedId.size, file },
      "HomeKit accessory catalog restored from disk",
    );
  }

  /** Schedule a write when this observation is worth persisting on its own. */
  private saveObservation(entry: CatalogEntry): void {
    const persisted = this.persistedLastSeenAt.get(entry.qualifiedId);
    if (persisted !== undefined && entry.lastSeenAt - persisted < LAST_SEEN_PERSIST_INTERVAL_MS) {
      return;
    }
    this.save();
  }

  private write(): Promise<void> {
    const next = this.saveChain.then(() => this.performWrite());
    this.saveChain = next;
    return next;
  }

  /** Serialize and atomically write the catalog; a failure is logged, never thrown. */
  private async performWrite(): Promise<void> {
    try {
      const contents = JSON.stringify(
        { version: CATALOG_VERSION, entries: this.entries() },
        null,
        2,
      );

      await mkdir(dirname(this.filePath), { recursive: true });
      await writeJsonAtomically(this.filePath, contents, this.logger, "HomeKit accessory catalog");

      this.persistedLastSeenAt.clear();
      for (const entry of this.byQualifiedId.values()) {
        this.persistedLastSeenAt.set(entry.qualifiedId, entry.lastSeenAt);
      }

      this.logger.debug(
        { entries: this.byQualifiedId.size, file: this.filePath },
        "HomeKit accessory catalog persisted",
      );
    } catch (err) {
      this.logger.error({ err, file: this.filePath }, "Failed to persist the accessory catalog");
    }
  }
}

/**
 * The capability fingerprint that guards a restore: a live descriptor whose
 * capabilities stringify differently from the persisted ones rebuilds the accessory
 * with the same UUID, so it keeps its identifier but gains the new services.
 */
export function capabilityFingerprint(capabilities: readonly Capability[]): string {
  return JSON.stringify(capabilities);
}

/** Structural guard for a JSON object read back from the catalog file. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Structural guard for one persisted catalog entry. */
function isCatalogEntry(value: unknown): value is CatalogEntry {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.qualifiedId === "string" &&
    typeof value.source === "string" &&
    typeof value.id === "string" &&
    typeof value.displayName === "string" &&
    typeof value.uuid === "string" &&
    UUID_PATTERN.test(value.uuid) &&
    typeof value.lastSeenAt === "number" &&
    Number.isFinite(value.lastSeenAt) &&
    Array.isArray(value.capabilities) &&
    value.capabilities.every((capability) => isPersistedCapability(capability))
  );
}

/** Structural guard for one persisted capability, including its nested features. */
function isPersistedCapability(value: unknown): value is Capability {
  if (!isPlainObject(value)) return false;
  if (typeof value.kind !== "string") return false;
  if (!isCapabilityValueType(value.valueType)) return false;
  if (!isPlainObject(value.access)) return false;
  if (typeof value.access.readable !== "boolean") return false;
  if (typeof value.access.writable !== "boolean") return false;

  if (value.name !== undefined && typeof value.name !== "string") return false;
  if (value.property !== undefined && typeof value.property !== "string") return false;
  if (value.unit !== undefined && typeof value.unit !== "string") return false;
  if (value.step !== undefined && typeof value.step !== "number") return false;

  if (value.range !== undefined) {
    if (!isPlainObject(value.range)) return false;
    if (value.range.min !== undefined && typeof value.range.min !== "number") return false;
    if (value.range.max !== undefined && typeof value.range.max !== "number") return false;
  }

  if (value.permittedValues !== undefined) {
    if (!Array.isArray(value.permittedValues)) return false;
    if (
      !value.permittedValues.every((item) => typeof item === "string" || typeof item === "number")
    ) {
      return false;
    }
  }

  if (value.features !== undefined) {
    if (!Array.isArray(value.features)) return false;
    if (!value.features.every((feature) => isPersistedCapability(feature))) return false;
  }

  return isOnOffValue(value.valueOn) && isOnOffValue(value.valueOff);
}

/** A capability's on/off encoding, when it declares one. */
function isOnOffValue(value: unknown): boolean {
  return (
    value === undefined ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  );
}

function isCapabilityValueType(value: unknown): value is CapabilityValueType {
  return CAPABILITY_VALUE_TYPES.some((type) => type === value);
}
