import type { DeviceObservation } from "@ts-ha/shared";
import type { Logger } from "pino";
import { type JsonFileSnapshot, JsonFileStore } from "../state/json-persistence.js";

/** A device's last-known state with the observation that produced it; reachability is deliberately not persisted. */
export interface DeviceStateRecord {
  state: Record<string, unknown>;
  observation: DeviceObservation;
}

/** Options for the DeviceStateStore; mirrors {@link StateManagerOptions}. */
export interface DeviceStateStoreOptions {
  /** Persist device state to a JSON file and restore on startup. @default true */
  persist?: boolean;

  /** JSON file path used when `persist` is true. @default "./device-state.json" */
  filePath?: string;

  /** Debounce before flushing a coalesced save; `0` saves every mutation. @default 1000 */
  flushIntervalMs?: number;
}

/** Durable unified store of last-known state and observation per device, keyed by qualified id; a seed, never an authority. */
export class DeviceStateStore {
  private readonly records: Map<string, DeviceStateRecord> = new Map();
  private readonly filePath: string;
  private readonly persistence: JsonFileStore;

  constructor(
    private readonly logger: Logger,
    options: DeviceStateStoreOptions = {},
  ) {
    this.filePath = options.filePath ?? "./device-state.json";
    this.persistence = new JsonFileStore({
      logger,
      filePath: this.filePath,
      label: "device state",
      persist: options.persist ?? true,
      flushIntervalMs: options.flushIntervalMs ?? 1000,
      serialize: () => this.serialize(),
      restore: (parsed) => this.restore(parsed),
      onPersisted: (count) => {
        this.logger.info({ devices: count, file: this.filePath }, "Device state persisted to disk");
      },
      onPersistFailed: (err) => {
        this.logger.error({ err, file: this.filePath }, "Failed to persist device state");
      },
      flushTarget: () => this.save(),
    });
  }

  /** Number of device records currently held. */
  get size(): number {
    return this.records.size;
  }

  /** Look up a record; the returned record is the store's own — treat it as read-only; only {@link record} should modify one. */
  get(qualifiedId: string): DeviceStateRecord | undefined {
    return this.records.get(qualifiedId);
  }

  /** Record state and observation (overwriting prior), shallow-copying caller state so later in-place mutation cannot alter the persisted value; schedules a coalesced save. */
  record(
    qualifiedId: string,
    state: Record<string, unknown>,
    observation: DeviceObservation,
  ): void {
    this.records.set(qualifiedId, { state: { ...state }, observation });
    this.persistence.scheduleSave();
  }

  /** Remove a device's record so it cannot reappear after restart; returns whether one existed and schedules a coalesced save. */
  prune(qualifiedId: string): boolean {
    const existed = this.records.delete(qualifiedId);
    if (existed) {
      this.persistence.scheduleSave();
    }
    return existed;
  }

  /** Every held qualified id as a fresh array, so pruning while iterating is safe. */
  keys(): string[] {
    return [...this.records.keys()];
  }

  /** Load persisted device state before sources start; restores each observation verbatim and skips malformed records with a warning. */
  async load(): Promise<void> {
    await this.persistence.load();
  }

  /** Load parsed records into the store, restoring each observation verbatim and warning on malformed entries. */
  private restore(parsed: Record<string, unknown>): void {
    for (const [qualifiedId, value] of Object.entries(parsed)) {
      if (isDeviceStateRecord(value)) {
        this.records.set(qualifiedId, value);
      } else {
        this.logger.warn({ qualifiedId }, "Skipping malformed device state record while loading");
      }
    }
    this.logger.info(
      { devices: this.records.size, file: this.filePath },
      "Device state restored from disk",
    );
  }

  /** Save state to disk; concurrent calls are serialized by the shared helper so they never open the same temp file at once. */
  async save(): Promise<void> {
    await this.persistence.save();
  }

  /** Build JSON contents and count; each record serializes individually so one unserializable value is skipped and logged. */
  private serialize(): JsonFileSnapshot {
    const data: Record<string, DeviceStateRecord> = {};
    for (const [qualifiedId, record] of this.records) {
      try {
        JSON.stringify(record);
        data[qualifiedId] = record;
      } catch (err) {
        this.logger.warn(
          { err, qualifiedId },
          "Skipping unserializable device state while persisting",
        );
      }
    }

    // Every surviving record was serialized individually above, so this cannot throw.
    const contents = JSON.stringify(data, null, 2);
    return { contents, count: Object.keys(data).length };
  }

  /** Cancel any pending coalesced save and write immediately; called on graceful shutdown so mutations in the current debounce window are not lost. */
  async flush(): Promise<void> {
    await this.persistence.flush();
  }
}

/** Structural guard for a persisted record read back from disk. */
function isDeviceStateRecord(value: unknown): value is DeviceStateRecord {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { state?: unknown; observation?: unknown };
  return (
    typeof candidate.state === "object" &&
    candidate.state !== null &&
    typeof candidate.observation === "object" &&
    candidate.observation !== null
  );
}
