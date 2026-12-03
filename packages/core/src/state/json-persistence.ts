import { copyFile, mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "pino";

/**
 * JSON-file persistence primitives shared by {@link StateManager} and
 * `DeviceStateStore`: an atomic temp-file + `fsync` + `.bak` write and a
 * load-with-backup-recovery flow, parameterised by a `label` for log lines.
 */

/**
 * Load and apply a JSON file, falling back to the `.bak` backup when the primary is
 * missing or corrupt; `apply` receives the parsed object and its source path.
 */
export async function readJsonWithBackup(
  filePath: string,
  logger: Logger,
  label: string,
  apply: (parsed: Record<string, unknown>, file: string) => void,
): Promise<void> {
  let data: string;
  try {
    data = await readFile(filePath, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      logger.debug({ file: filePath }, `No persisted ${label} file found, starting fresh`);
    } else {
      logger.error({ err, file: filePath }, `Failed to load persisted ${label}`);
    }
    return;
  }

  try {
    apply(JSON.parse(data) as Record<string, unknown>, filePath);
    return;
  } catch (err) {
    // Primary file is corrupt/unparseable — attempt recovery from the backup.
    logger.error(
      { err, file: filePath },
      `Persisted ${label} file is corrupt, attempting backup recovery`,
    );
  }

  const backupPath = `${filePath}.bak`;
  try {
    const backup = await readFile(backupPath, "utf-8");
    apply(JSON.parse(backup) as Record<string, unknown>, backupPath);
  } catch (err) {
    logger.error(
      { err, file: backupPath },
      `Backup ${label} file missing or corrupt, starting with an empty store`,
    );
  }
}

/**
 * Durably write `contents` to `filePath`: temp file, `fsync`, `.bak` backup, then an atomic
 * rename. The caller ensures the parent directory exists.
 */
export async function writeJsonAtomically(
  filePath: string,
  contents: string,
  logger: Logger,
  label: string,
): Promise<void> {
  const tmpPath = `${filePath}.tmp`;

  const fh = await open(tmpPath, "w");
  try {
    await fh.writeFile(contents, "utf-8");
    await fh.sync();
  } finally {
    await fh.close();
  }

  // Best-effort backup of the previous good file — a failed backup (e.g. the
  // file does not exist yet) MUST NOT block the primary save.
  try {
    await copyFile(filePath, `${filePath}.bak`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      logger.warn({ err, file: filePath }, `Failed to back up prior ${label} file`);
    }
  }

  await rename(tmpPath, filePath);
}

/** The exact JSON contents and the count reported to the success callback. */
export interface JsonFileSnapshot {
  /** Exact JSON written to disk. */
  contents: string;

  /** Count reported to the success callback. */
  count: number;
}

/** Inputs to a {@link JsonFileStore}; the store owns the timer, save chain and logging. */
export interface JsonFileStoreOptions {
  logger: Logger;

  /** Path of the primary file; `<filePath>.bak` and `<filePath>.tmp` sit beside it. */
  filePath: string;

  /** Passed to the primitives for their log lines, e.g. `"state"`. */
  label: string;

  /**
   * Whether to load, schedule and write at all.
   *
   * @default true
   */
  persist?: boolean;

  /**
   * Milliseconds to wait after a mutation before flushing a coalesced save; `0` saves on
   * every mutation.
   *
   * @default 1000
   */
  flushIntervalMs?: number;

  /** Produce the exact contents to write plus the count reported on success. */
  serialize: () => JsonFileSnapshot;

  /** Apply parsed contents read back from `file` (the primary or its `.bak`). */
  restore: (parsed: Record<string, unknown>, file: string) => void;

  /** Called after a successful write with the serialized snapshot's count. */
  onPersisted: (count: number) => void;

  /** Called when a write fails; it may throw without rejecting {@link JsonFileStore.save}. */
  onPersistFailed: (err: unknown) => void;

  /**
   * Save path a scheduled or explicit flush runs.
   *
   * @default () => this.save()
   */
  flushTarget?: () => Promise<void>;
}

/**
 * A JSON file behind an in-memory store: load-with-backup-recovery, chain-serialized
 * saves, and a single coalescing write-behind timer.
 */
export class JsonFileStore {
  private readonly logger: Logger;
  private readonly filePath: string;
  private readonly label: string;
  private readonly persist: boolean;
  private readonly flushIntervalMs: number;
  private readonly serialize: () => JsonFileSnapshot;
  private readonly restore: (parsed: Record<string, unknown>, file: string) => void;
  private readonly onPersisted: (count: number) => void;
  private readonly onPersistFailed: (err: unknown) => void;

  /** Resolved at call time so a replaced public `save()` is honoured. */
  private readonly flushTarget?: () => Promise<void>;

  /** Pending coalesced-save timer, or `null` when no save is scheduled. */
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  /** Chains every save so no two writes run concurrently on the same file. */
  private saveChain: Promise<void> = Promise.resolve();

  constructor(options: JsonFileStoreOptions) {
    this.logger = options.logger;
    this.filePath = options.filePath;
    this.label = options.label;
    this.persist = options.persist ?? true;
    this.flushIntervalMs = options.flushIntervalMs ?? 1000;
    this.serialize = options.serialize;
    this.restore = options.restore;
    this.onPersisted = options.onPersisted;
    this.onPersistFailed = options.onPersistFailed;
    this.flushTarget = options.flushTarget;
  }

  /** Load the primary file, recovering from the `.bak` backup on corruption. */
  async load(): Promise<void> {
    if (!this.persist) return;
    await readJsonWithBackup(this.filePath, this.logger, this.label, (parsed, file) =>
      this.restore(parsed, file),
    );
  }

  /** Write the current contents to disk; concurrent calls are serialized. */
  async save(): Promise<void> {
    if (!this.persist) return;
    const next = this.saveChain.then(() => this.performSave());
    // however performSave() resolves, keep the chain alive for the next caller
    this.saveChain = next;
    return next;
  }

  /**
   * Schedule a coalesced save after a mutation: the first write in an idle period starts
   * the timer and later writes ride along. `flushIntervalMs: 0` saves on every mutation.
   */
  scheduleSave(): void {
    if (!this.persist) return;

    if (this.flushIntervalMs <= 0) {
      // Fire-and-forget: performSave() never rejects, so no unhandled rejection here.
      void this.runFlushTarget();
      return;
    }

    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.runFlushTarget();
    }, this.flushIntervalMs);
    // Never let a pending save keep the process alive on its own — the engine's
    // graceful shutdown path calls flush() explicitly.
    this.flushTimer.unref?.();
  }

  /** Cancel any pending coalesced save and perform one immediately, awaited on shutdown. */
  async flush(): Promise<void> {
    if (!this.persist) return;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    await this.runFlushTarget();
  }

  /** Perform one write; never throws, so the save chain never rejects. */
  private async performSave(): Promise<void> {
    try {
      const { contents, count } = this.serialize();
      await mkdir(dirname(this.filePath), { recursive: true });
      await writeJsonAtomically(this.filePath, contents, this.logger, this.label);
      this.onPersisted(count);
    } catch (err) {
      this.reportFailure(err);
    }
  }

  /** Report a failed write without letting a throwing callback or logger reject the save. */
  private reportFailure(err: unknown): void {
    try {
      this.onPersistFailed(err);
    } catch (callbackErr) {
      // A throwing failure callback must not wedge the save chain; the log is best-effort.
      try {
        this.logger.error({ err: callbackErr }, `Failed to report ${this.label} persist failure`);
      } catch {
        // Logging itself failed; there is nowhere left to report to.
      }
    }
  }

  /** Run the configured flush target, or this store's save path by default. */
  private runFlushTarget(): Promise<void> {
    return this.flushTarget ? this.flushTarget() : this.save();
  }
}
