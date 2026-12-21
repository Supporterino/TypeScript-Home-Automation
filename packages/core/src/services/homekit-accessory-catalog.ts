/**
 * Durable accessory identity for the HomeKit bridge: a JSON catalog in `persistPath`
 * recording each bridged accessory's device, capabilities, and frozen UUID.
 */
import type { Capability } from "@ts-ha/shared";
import { capabilitySchema } from "@ts-ha/shared/capabilities-schema";
import type { Logger } from "pino";
import type { DeviceSourceStatus } from "../device-sources/aggregate.js";
import type { DeviceDescriptor } from "../device-sources/device-source.js";
import { JsonFileStore } from "../state/json-persistence.js";

/** File name of the accessory catalog inside the bridge's `persistPath`. */
export const ACCESSORY_CATALOG_FILE_NAME = "accessory-catalog.json";

/** On-disk schema version, so a future incompatible shape can be migrated. */
const CATALOG_VERSION = 1;

/** Coalescing window for a debounced catalog write. */
const DEFAULT_DEBOUNCE_MS = 1000;

/**
 * Observation-only refresh granularity for `lastSeenAt` (hourly); structural changes
 * (new, rename, capability change, remove, prune) always persist.
 */
const LAST_SEEN_PERSIST_INTERVAL_MS = 60 * 60 * 1000;

const MS_PER_DAY = 86_400_000;

/**
 * HAP UUID shape (`uuid.isValid`), kept local to avoid eagerly loading the native module.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One catalogued accessory: enough to rebuild the same HAP accessory with the same identity. */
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
  /** Milliseconds a catalog write is coalesced for; `0` saves on the next tick. @default 1000 */
  debounceMs?: number;
}

/** Inputs to a retention prune pass. */
export interface PruneRequest {
  /** Every registered source's availability, start status, and enumeration readiness this run. */
  sources: readonly DeviceSourceStatus[];
  /** Qualified ids present in the current total enumeration. */
  enumeratedIds: ReadonlySet<string>;
  /** Epoch milliseconds of the prune pass. */
  now: number;
  /** Absence window in days; `0` (or less) disables pruning. */
  retentionDays: number;
}

/**
 * The persisted accessory catalog: an in-memory map of entries backed by a debounced,
 * atomically-written JSON file in `persistPath`.
 */
export class HomekitAccessoryCatalog {
  private readonly byQualifiedId: Map<string, CatalogEntry> = new Map();

  /** `lastSeenAt` as last written to disk, so an observation alone does not rewrite. */
  private readonly persistedLastSeenAt: Map<string, number> = new Map();

  private readonly debounceMs: number;

  private readonly persistence: JsonFileStore;

  constructor(
    private readonly logger: Logger,
    private readonly filePath: string,
    options: HomekitAccessoryCatalogOptions = {},
  ) {
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.persistence = new JsonFileStore({
      logger: this.logger,
      filePath: this.filePath,
      label: "HomeKit accessory catalog",
      // `0` means "write on the next tick" here; the helper treats `0` as per-mutation.
      flushIntervalMs: Math.max(this.debounceMs, 1),
      serialize: () => ({
        contents: JSON.stringify({ version: CATALOG_VERSION, entries: this.entries() }, null, 2),
        count: this.byQualifiedId.size,
      }),
      restore: (parsed, file) => this.restore(parsed, file),
      onPersisted: () => {
        this.persistedLastSeenAt.clear();
        for (const entry of this.byQualifiedId.values()) {
          this.persistedLastSeenAt.set(entry.qualifiedId, entry.lastSeenAt);
        }
        this.logger.debug(
          { entries: this.byQualifiedId.size, file: this.filePath },
          "HomeKit accessory catalog persisted",
        );
      },
      onPersistFailed: (err) => {
        this.logger.error({ err, file: this.filePath }, "Failed to persist the accessory catalog");
      },
    });
  }

  /**
   * Load from disk, falling back to the `.bak` backup and then to an empty catalog
   * when the primary file is missing or corrupt; startup never fails on bad data.
   */
  async load(): Promise<void> {
    await this.persistence.load();
  }

  /** Schedule a debounced write; repeated calls inside one window coalesce into one. */
  save(): void {
    this.persistence.scheduleSave();
  }

  /** Cancel any pending timer and persist immediately (shutdown). */
  async flush(): Promise<void> {
    await this.persistence.flush();
  }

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

  /**
   * Record an observed device with its created UUID. An existing entry keeps its UUID
   * (identity is frozen) while display name, capabilities, and `lastSeenAt` refresh.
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

  /** Advance an entry's `lastSeenAt` for an already-bridged device without touching identity. */
  touch(qualifiedId: string): void {
    const entry = this.byQualifiedId.get(qualifiedId);
    if (!entry) return;
    entry.lastSeenAt = Date.now();
    this.saveObservation(entry);
  }

  /** Drop an entry outright (device hidden via `DeviceVisibility`) so it is not resurrected. */
  remove(qualifiedId: string): boolean {
    if (!this.byQualifiedId.delete(qualifiedId)) return false;
    this.persistedLastSeenAt.delete(qualifiedId);
    this.save();
    return true;
  }

  /**
   * Drop aged-out entries from available, started, enumerated sources; unavailable,
   * unstarted, or unenumerated sources are never pruned. Returns the pruned entries.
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

  /**
   * Restore a parsed catalog, validating each entry individually; a structurally invalid
   * file throws so the backup copy is tried.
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
    // Duplicate UUID: first entry in file order wins; replaying another steals its identity/AID.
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
}

/**
 * Fingerprint that detects capability changes on restore while preserving the UUID, so a
 * rebuilt accessory keeps its identifier and gains the new services.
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
    value.capabilities.every((capability) => capabilitySchema.safeParse(capability).success)
  );
}
