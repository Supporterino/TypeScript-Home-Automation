import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { HomekitStatus } from "@ts-ha/shared";
import type { Bridge, HAPStorage, uuid as UuidModule } from "hap-nodejs";
import type { Hono } from "hono";
import type { Logger } from "pino";
import type { AggregateDeviceSource, DeviceSourceStatus } from "../device-sources/aggregate.js";
import type { StateToggleConfig } from "../device-sources/state-source.js";
import type { DeviceVisibility } from "../device-visibility.js";
import {
  ACCESSORY_CATALOG_FILE_NAME,
  HomekitAccessoryCatalog,
} from "./homekit-accessory-catalog.js";
import type { CreatedAccessory } from "./homekit-descriptor-factory.js";
import type { AccessorySink, AccessorySource } from "./homekit-sources/accessory-source.js";
import type { DeviceCatalogSource } from "./homekit-sources/device-catalog-source.js";
import type { CoreContext, ServicePlugin } from "./service-plugin.js";

export type { StateToggleConfig };

export const HOMEKIT_SERVICE_KEY = "homekit";

/** HAP category code for a Bridge accessory. */
const HAP_CATEGORY_BRIDGE = 2;

/** Default bound, in ms, on waiting for every available device source to enumerate. */
const DEFAULT_READY_TIMEOUT_MS = 20_000;

/** Default absence window, in days, after which a catalogued accessory may be pruned. */
const DEFAULT_ACCESSORY_RETENTION_DAYS = 30;

/** How often the readiness gate re-reads `devices.sources()` while it waits. */
const ENUMERATION_POLL_INTERVAL_MS = 100;

/** Resolve after `ms`. */
function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * Seed for the bridge's stable HomeKit UUID — the configured username (MAC) alone,
 * so bridge identity survives renames.
 */
export function bridgeUuidSeed(username: string): string {
  return username;
}

/** The HAP storage files `hap-nodejs` persists for one bridge, keyed by its `username`. */
interface HapStorageFileNames {
  /** `AccessoryInfo.<device-id>.json` — pairing: PIN, key pair, and paired controllers. */
  accessoryInfo: string;
  /** `IdentifierCache.<device-id>.json` — UUID→AID and UUID→IID mappings. */
  identifierCache: string;
}

/**
 * The file names `hap-nodejs` uses for a bridge's HAP storage (v0.14): username's
 * colons dropped, remainder upper-cased. Reimplemented to avoid `hap-nodejs` internals.
 */
function hapStorageFileNames(username: string): HapStorageFileNames {
  const deviceId = username.replace(/:/g, "").toUpperCase();
  return {
    accessoryInfo: `AccessoryInfo.${deviceId}.json`,
    identifierCache: `IdentifierCache.${deviceId}.json`,
  };
}

/** Read a file, or `null` when it is absent or unreadable — diagnostics never throw. */
async function readOptionalFile(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf-8");
  } catch {
    return null;
  }
}

/** Whether `file` exists, treating any probe failure as absent. */
async function fileExists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Paired-controller count from an `AccessoryInfo` file, or `null` when unreadable.
 * Only this count is surfaced: that file holds the PIN and pairing keys, which are never logged.
 */
function countPairedControllers(contents: string): number | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;

  const { pairedClients } = parsed as { pairedClients?: unknown };
  if (typeof pairedClients !== "object" || pairedClients === null) return 0;
  return Object.keys(pairedClients).length;
}

export type { HomekitStatus } from "@ts-ha/shared";

/** The lazily loaded `hap-nodejs` constructs bridge preparation needs. */
interface HapModules {
  Bridge: typeof Bridge;
  HAPStorage: typeof HAPStorage;
  uuid: typeof UuidModule;
}

/** Configuration options for the `HomekitService`. */
export interface HomekitServiceOptions {
  /**
   * HomeKit pairing PIN in the format "XXX-XX-XXX".
   * @example "031-45-154"
   */
  pinCode: string;

  /**
   * Directory for persisted HAP pairing data, created if absent; part of HAP storage identity.
   * @default "./homekit-persist"
   */
  persistPath?: string;

  /**
   * Display name advertised to the Home app.
   * @default "TS-Home-Automation"
   */
  bridgeName?: string;

  /**
   * TCP port the HAP server listens on; each bridge uses a unique port.
   * @default 47128
   */
  port?: number;

  /**
   * HAP bridge MAC address ("XX:XX:XX:XX:XX:XX"); unique on the network.
   * @default "CC:22:3D:E3:CE:F8"
   */
  username?: string;

  /** Network interfaces or IPs to advertise mDNS on (`publish({ bind })`); undefined uses all. */
  bind?: string | string[];

  /**
   * Bound, in ms, on waiting for sources to start and enumerate; also the fallback timer delay.
   * @default 20000
   */
  readyTimeoutMs?: number;

  /**
   * Days an absent catalogued accessory stays before pruning (while enumerated); `0` disables pruning.
   * @default 30
   */
  accessoryRetentionDays?: number;

  /** @deprecated Device refresh is owned by each device source; this option has no effect. */
  pollIntervalMs?: number;

  /** @deprecated Moved to `createEngine({ stateToggles: [...] })`; rejected here if present. */
  stateToggles?: StateToggleConfig[];
}

/**
 * A `ServicePlugin` that advertises a HAP bridge via `hap-nodejs` and bridges the
 * shared `AggregateDeviceSource`'s devices into HomeKit.
 */
export class HomekitService implements ServicePlugin {
  readonly serviceKey = HOMEKIT_SERVICE_KEY;

  private bridge: Bridge | null = null;
  /** Set to `true` only after `bridge.publish()` resolves successfully. */
  private published = false;

  /** Maps qualifiedId → CreatedAccessory. */
  private readonly accessories: Map<string, CreatedAccessory> = new Map();

  private sources: AccessorySource[] = [];

  /** Retained typed so publication can re-enumerate it. */
  private catalogSource: DeviceCatalogSource | null = null;

  /** Persisted accessory catalog, loaded in preparation and flushed on stop. */
  private catalog: HomekitAccessoryCatalog | null = null;

  /** Catalog ids at load time, to distinguish restored accessories from live ones. */
  private catalogRestoredIds: ReadonlySet<string> = new Set();

  /** Publish parameters resolved during preparation, consumed by the publish task. */
  private publishTarget: { username: string; port: number } | null = null;

  /** In-flight publication, so the engine-ready and fallback paths publish once. */
  private publishTask: Promise<void> | null = null;

  /** Fallback publication timer, armed in `onStart()` and cleared by `onEngineReady()`. */
  private readyTimer: ReturnType<typeof setTimeout> | null = null;

  /** Set by `onStop()` so a waiting publication aborts instead of racing shutdown. */
  private stopping = false;

  /** Engine's device-sources-started signal; `null` when running standalone. */
  private deviceSourcesStarted: Promise<void> | null = null;

  /** Resolved by `onStop()`; aborts a bounded wait so shutdown never blocks on it. */
  private stopSignal: Promise<void> | null = null;
  private signalStop: (() => void) | null = null;

  /** Effective bound, in ms, on the enumeration wait before publication. */
  private readonly readyTimeoutMs: number;

  /** Effective accessory-retention window in days; `0` disables pruning. */
  private readonly accessoryRetentionDays: number;

  constructor(
    private readonly logger: Logger,
    private readonly devices: AggregateDeviceSource,
    private readonly options: HomekitServiceOptions,
    private readonly visibility: DeviceVisibility,
  ) {
    // stateToggles moved to engine-level configuration; reject the old location explicitly.
    if (this.options.stateToggles !== undefined) {
      throw new Error(
        "HomekitServiceOptions.stateToggles is no longer supported. " +
          "Configure state toggles via createEngine({ stateToggles: [...] }) instead.",
      );
    }
    this.readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    this.accessoryRetentionDays =
      options.accessoryRetentionDays ?? DEFAULT_ACCESSORY_RETENTION_DAYS;
  }

  /** Snapshot of the current bridge state; safe to call before `onStart`. */
  getStatus(): HomekitStatus {
    return {
      running: this.published,
      bridgeName: this.options.bridgeName ?? "TS-Home-Automation",
      port: this.options.port ?? 47128,
      username: this.options.username ?? "CC:22:3D:E3:CE:F8",
      persistPath: resolve(this.options.persistPath ?? "./homekit-persist"),
      accessoryCount: this.accessories.size,
      bind: this.options.bind,
    };
  }

  /** Effective readiness and retention settings after applying defaults. */
  getEffectiveOptions(): { readyTimeoutMs: number; accessoryRetentionDays: number } {
    return {
      readyTimeoutMs: this.readyTimeoutMs,
      accessoryRetentionDays: this.accessoryRetentionDays,
    };
  }

  /** Mounts `GET /api/homekit/status`, protected by the `/api/*` auth middleware. */
  registerRoutes(app: Hono): void {
    app.get("/api/homekit/status", (c) => c.json(this.getStatus()));
  }

  /**
   * Prepares the bridge and starts the accessory sources; publication is deferred
   * because publishing a partial accessory set makes HomeKit drop and renumber accessories.
   */
  async onStart(ctx: CoreContext): Promise<void> {
    const modules = await this.loadHapModules();
    if (!modules) return;

    const persistPath = resolve(this.options.persistPath ?? "./homekit-persist");
    const username = this.options.username ?? "CC:22:3D:E3:CE:F8";

    this.stopping = false;
    this.published = false;
    this.publishTask = null;
    // Engine's phase signal, so the fallback timer cannot publish before the device
    // surface exists; a fresh stop signal aborts bounded waits as soon as shutdown starts.
    this.deviceSourcesStarted = ctx.deviceSourcesStarted ?? null;
    this.stopSignal = new Promise<void>((resolve) => {
      this.signalStop = resolve;
    });

    const { bridgeName, port } = await this.prepareBridge(persistPath, username, modules);
    await this.startAccessorySources();
    this.armReadyFallback();

    this.logger.info(
      {
        bridgeName,
        port,
        username,
        readyTimeoutMs: this.readyTimeoutMs,
        accessories: this.accessories.size,
        sources: this.sources.map((s) => s.name),
      },
      "HomeKit bridge prepared — publication deferred until the device surface is ready",
    );
  }

  /**
   * Lazily loads `hap-nodejs` so importing `HomekitService` does not evaluate it
   * (native cipher checks); installs the Bun chacha20-poly1305 polyfill first.
   */
  private async loadHapModules(): Promise<HapModules | null> {
    await import("./homekit-crypto-polyfill.js");

    try {
      const hap = await import("hap-nodejs");
      return {
        Bridge: hap.Bridge,
        HAPStorage: hap.HAPStorage,
        uuid: hap.uuid,
      };
    } catch (err) {
      this.logger.error({ err }, "hap-nodejs failed to load — HomeKit bridge cannot start.");
      return null;
    }
  }

  /** Configures HAP storage, scans diagnostics, loads the catalog, and creates the bridge without publishing. */
  private async prepareBridge(
    persistPath: string,
    username: string,
    modules: HapModules,
  ): Promise<{ bridgeName: string; port: number }> {
    const bridgeName = this.options.bridgeName ?? "TS-Home-Automation";
    const port = this.options.port ?? 47128;

    // Resolve to absolute path because node-persist resolves relative paths against
    // its own __dirname inside node_modules, which is often read-only in containers.
    modules.HAPStorage.setCustomStoragePath(persistPath);

    // Load the catalog before anything is bridged so catalogued accessories are seeded
    // first with the identifiers HomeKit already knows.
    this.catalog = new HomekitAccessoryCatalog(
      this.logger,
      join(persistPath, ACCESSORY_CATALOG_FILE_NAME),
    );
    await this.catalog.load();
    this.catalogRestoredIds = new Set(this.catalog.entries().map((entry) => entry.qualifiedId));

    // Diagnostics run before the bridge is created so they do not observe files this run writes.
    await this.logStartupDiagnostics(persistPath, username);

    // Seed the UUID from the configured username (MAC) so bridge identity survives renames.
    this.bridge = new modules.Bridge(bridgeName, modules.uuid.generate(bridgeUuidSeed(username)));
    // Identity durability: a temporarily absent accessory must never have its AID/IID recycled.
    this.bridge.disableUnusedIDPurge();
    this.publishTarget = { username, port };

    return { bridgeName, port };
  }

  /** Builds and starts the single device-catalog accessory source. */
  private async startAccessorySources(): Promise<void> {
    const catalogSource = await this.buildCatalogSource();
    this.catalogSource = catalogSource;
    this.sources = [catalogSource];
    await catalogSource.start(this.createSink());
  }

  /** Arms the unref'd fallback timer that publishes when `onEngineReady()` is never invoked. */
  private armReadyFallback(): void {
    // Fallback publishes through the same device-sources/enumeration gates after
    // `readyTimeoutMs` (unref'd; the standalone path has no engine signal).
    this.readyTimer = setTimeout(() => {
      this.readyTimer = null;
      if (this.deviceSourcesStarted) {
        // A signal was supplied but never resolved: genuine engine-readiness loss.
        this.logger.warn(
          { timeoutMs: this.readyTimeoutMs },
          "Engine readiness was never signalled — publishing the HomeKit bridge on the fallback timer",
        );
      } else {
        // No signal: standalone or embedded service, where this is the supported path.
        this.logger.info(
          { timeoutMs: this.readyTimeoutMs },
          "No engine readiness signal is configured — publishing the HomeKit bridge on the fallback timer",
        );
      }
      void this.schedulePublish();
    }, this.readyTimeoutMs);
    this.readyTimer.unref?.();
  }

  /** Clears the fallback timer and schedules publication; the enumeration wait runs in the task. */
  async onEngineReady(_ctx: CoreContext): Promise<void> {
    this.clearReadyTimer();
    void this.schedulePublish();
  }

  async onStop(): Promise<void> {
    this.stopping = true;
    // Wakes a publication waiting on the phase signal; it sees `stopping` and returns.
    this.signalStop?.();
    this.signalStop = null;
    this.clearReadyTimer();

    // Flushed before teardown so a debounced write from this run is not lost.
    await this.catalog?.flush();

    const bridge = this.bridge;
    // Cleared before awaiting so an in-flight publish aborts instead of publishing.
    this.bridge = null;

    const publishTask = this.publishTask;
    if (publishTask) await publishTask;

    await this.stopSources();
    // Sources can deliver a late notification while stopping; flush before dropping the catalog.
    await this.catalog?.flush();
    this.accessories.clear();
    this.published = false;
    this.publishTarget = null;
    this.catalog = null;
    this.catalogRestoredIds = new Set();
    this.deviceSourcesStarted = null;
    this.stopSignal = null;

    if (bridge) {
      await bridge.unpublish();
      this.logger.info("HomeKit bridge unpublished");
    }
  }

  /**
   * Logs `persistPath`, HAP file presence, paired-controller count and catalog size only; PIN and pairing keys are never logged.
   * Warns when HAP storage has no accessory info while the catalog is non-empty (persist path may not be durable).
   */
  private async logStartupDiagnostics(persistPath: string, username: string): Promise<void> {
    const names = hapStorageFileNames(username);
    const accessoryInfo = await readOptionalFile(join(persistPath, names.accessoryInfo));
    const identifierCacheFound = await fileExists(join(persistPath, names.identifierCache));
    const catalogEntries = this.catalog?.entries().length ?? 0;

    this.logger.info(
      {
        persistPath,
        accessoryInfoFound: accessoryInfo !== null,
        identifierCacheFound,
        pairedControllers: accessoryInfo === null ? null : countPairedControllers(accessoryInfo),
        catalogEntries,
      },
      "HomeKit HAP storage inspected at startup",
    );

    if (accessoryInfo !== null || catalogEntries === 0) return;

    this.logger.warn(
      { persistPath, catalogEntries, identifierCacheFound },
      "HomeKit HAP storage holds no accessory information while the accessory catalog is not empty — this persist path may not be durable",
    );
  }

  /**
   * Starts publication once if none is running or already published; both paths share
   * the same device-sources and enumeration gates.
   */
  private schedulePublish(): Promise<void> {
    if (this.published) return Promise.resolve();
    const inFlight = this.publishTask;
    if (inFlight) return inFlight;

    const task: Promise<void> = this.publishWhenReady()
      .catch((err: unknown) => {
        // Both call sites fire-and-forget and `onStop()` awaits this task: it must never reject.
        this.logger.error({ err }, "HomeKit publication task failed");
      })
      .finally(() => {
        if (this.publishTask === task) this.publishTask = null;
      });
    this.publishTask = task;
    return task;
  }

  /**
   * Waits for the device surface, re-enumerates it, then publishes. Never rejects:
   * failures are logged and torn down so engine readiness never depends on HomeKit.
   */
  private async publishWhenReady(): Promise<void> {
    const bridge = this.bridge;
    const target = this.publishTarget;
    if (!bridge || !target) return;

    let deviceSourcesWaitMs = 0;
    let enumerationWaitMs = 0;
    try {
      // A slow engine reports every source as not started, trivially satisfying the
      // enumeration gate; wait for its phase signal before enumerating.
      deviceSourcesWaitMs = await this.waitForDeviceSources();
      if (this.stopping || this.bridge !== bridge) return;

      enumerationWaitMs = await this.waitForEnumeration();
      if (this.stopping || this.bridge !== bridge) return;

      // Re-enumerate right before publishing to catch devices populated during `start()`.
      this.catalogSource?.refresh();

      await bridge.publish({
        username: target.username,
        pincode: this.options.pinCode,
        port: target.port,
        category: HAP_CATEGORY_BRIDGE,
        bind: this.options.bind,
      });
    } catch (err) {
      this.logger.error(
        { err },
        "HomeKit bridge publication failed — tearing down started sources",
      );
      await this.teardownStartedSources();
      return;
    }

    if (this.stopping || this.bridge !== bridge) return;

    this.published = true;
    // Captured before pruning so the log describes what was published.
    const accessories = this.accessories.size;
    // Diagnostics and pruning must not fail the published bridge or break shutdown.
    try {
      const restoredFromCatalog = this.countRestoredFromCatalog();
      this.pruneAccessoryCatalog();
      this.logger.info(
        {
          accessories,
          restoredFromCatalog,
          deviceSourcesWaitMs,
          enumerationWaitMs,
          pendingSources: this.pendingSourceIds(),
          port: target.port,
          username: target.username,
        },
        "HomeKit bridge published — open the Home app and scan the PIN to pair",
      );
    } catch (err) {
      this.logger.error(
        { err },
        "HomeKit post-publication diagnostics or pruning failed — the bridge remains published",
      );
    }
  }

  /** Accessories restored from the catalog that no live source reports. */
  private countRestoredFromCatalog(): number {
    const live = new Set(this.devices.listVisible().map((descriptor) => descriptor.qualifiedId));
    let restored = 0;
    for (const qualifiedId of this.accessories.keys()) {
      if (this.catalogRestoredIds.has(qualifiedId) && !live.has(qualifiedId)) restored += 1;
    }
    return restored;
  }

  /** Available, started sources that have not enumerated this run. */
  private pendingSources(): DeviceSourceStatus[] {
    return this.devices
      .sources()
      .filter((source) => source.available && source.started && !source.hasEnumerated);
  }

  private pendingSourceIds(): string[] {
    return this.pendingSources().map((source) => source.id);
  }

  /** Reports sources the gate excludes because they never started, making the exclusion observable. */
  private logNotStartedSources(): void {
    const notStarted = this.devices
      .sources()
      .filter((source) => !source.started)
      .map((source) => source.id);
    if (notStarted.length === 0) return;
    this.logger.debug(
      { sources: notStarted },
      "HomeKit readiness gate is not waiting on device sources that did not start",
    );
  }

  /**
   * Waits for the engine's device-sources-started signal, bounded by `readyTimeoutMs`
   * and aborted by `onStop()`; returns elapsed ms (0 when no signal was supplied).
   */
  private async waitForDeviceSources(): Promise<number> {
    const signal = this.deviceSourcesStarted;
    if (!signal) return 0;

    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<"bound">((resolve) => {
      timer = setTimeout(() => resolve("bound"), this.readyTimeoutMs);
      timer.unref?.();
    });

    // A rejected signal counts as settled rather than holding publication past the bound.
    const settled = signal.then(
      () => "started" as const,
      () => "started" as const,
    );
    const racers: Promise<"started" | "stopped" | "bound">[] = [settled, bound];
    if (this.stopSignal) {
      racers.push(this.stopSignal.then(() => "stopped" as const));
    }

    try {
      const outcome = await Promise.race(racers);
      const elapsedMs = Date.now() - startedAt;
      if (outcome === "bound") {
        this.logger.warn(
          { elapsedMs, timeoutMs: this.readyTimeoutMs },
          "HomeKit publication proceeding before the engine started every device source",
        );
      }
      return elapsedMs;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Polls `devices.sources()` until every available, started source enumerates or
   * `readyTimeoutMs` elapses; unavailable and unstarted sources are excluded.
   */
  private async waitForEnumeration(): Promise<number> {
    const startedAt = Date.now();
    this.logNotStartedSources();
    for (;;) {
      if (this.stopping) return Date.now() - startedAt;

      const pending = this.pendingSources();
      if (pending.length === 0) return Date.now() - startedAt;

      const elapsedMs = Date.now() - startedAt;
      if (elapsedMs >= this.readyTimeoutMs) {
        this.logger.warn(
          {
            pendingSources: pending.map((source) => source.id),
            elapsedMs,
            timeoutMs: this.readyTimeoutMs,
          },
          "HomeKit publication proceeding before every device source enumerated",
        );
        return elapsedMs;
      }

      await sleep(Math.min(ENUMERATION_POLL_INTERVAL_MS, this.readyTimeoutMs - elapsedMs));
    }
  }

  private clearReadyTimer(): void {
    if (!this.readyTimer) return;
    clearTimeout(this.readyTimer);
    this.readyTimer = null;
  }

  /**
   * Prunes catalog entries confirmed absent by an enumerated source past `accessoryRetentionDays`,
   * once after publication; entries of unavailable or unstarted sources are never pruned.
   */
  private pruneAccessoryCatalog(): void {
    const catalog = this.catalog;
    if (!catalog) return;

    const pruned = catalog.prune({
      sources: this.devices.sources(),
      enumeratedIds: new Set(this.devices.list().map((descriptor) => descriptor.qualifiedId)),
      now: Date.now(),
      retentionDays: this.accessoryRetentionDays,
    });
    if (pruned.length === 0) return;

    for (const entry of pruned) {
      this.catalogSource?.remove(entry.qualifiedId);
    }

    this.logger.info(
      {
        pruned: pruned.map((entry) => entry.qualifiedId),
        retentionDays: this.accessoryRetentionDays,
      },
      "HomeKit accessory catalog entries aged out — their accessories are no longer bridged",
    );
  }

  /** Constructs the single device-catalog source, lazily importing its HAP-dependent modules. */
  private async buildCatalogSource(): Promise<DeviceCatalogSource> {
    const { createAccessoryFromDescriptor } = await import("./homekit-descriptor-factory.js");
    const { DeviceCatalogSource: SourceCtor } = await import(
      "./homekit-sources/device-catalog-source.js"
    );
    return new SourceCtor(
      this.devices,
      this.visibility,
      this.logger,
      createAccessoryFromDescriptor,
      this.catalog,
    );
  }

  /** Stops started sources and resets bridge state after a failed publication. */
  private async teardownStartedSources(): Promise<void> {
    await this.stopSources();
    this.accessories.clear();
    this.published = false;
    this.publishTarget = null;
    this.bridge = null;
  }

  /** Stop every started accessory source and forget them. */
  private async stopSources(): Promise<void> {
    for (const source of this.sources) {
      try {
        await source.stop();
      } catch (err) {
        this.logger.error({ err, source: source.name }, "Error stopping accessory source");
      }
    }
    this.sources = [];
    this.catalogSource = null;
  }

  /** Creates the sink that bridges added accessories onto the HAP bridge. */
  private createSink(): AccessorySink {
    return {
      add: (id, accessory) => {
        if (!this.bridge) return;
        if (this.accessories.has(id)) {
          this.logger.debug({ id }, "Accessory already bridged — skipping");
          return;
        }
        this.accessories.set(id, accessory);
        this.bridge.addBridgedAccessory(accessory.accessory);
        this.logger.debug({ id, uuid: accessory.accessory.UUID }, "HomeKit accessory bridged");
      },
      remove: (id) => {
        if (!this.bridge) return;
        const created = this.accessories.get(id);
        if (!created) return;
        this.bridge.removeBridgedAccessory(created.accessory);
        this.accessories.delete(id);
        this.logger.debug({ id }, "HomeKit accessory unbridged");
      },
    };
  }
}
