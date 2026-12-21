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
 * The seed string hashed into the bridge's stable HomeKit UUID — the configured
 * username (MAC address) alone. A hap-nodejs-independent function so the
 * characterisation test can freeze this pairing-critical value without importing it.
 */
export function bridgeUuidSeed(username: string): string {
  return username;
}

/** The HAP storage files `hap-nodejs` persists for one bridge, keyed by its `username`. */
interface HapStorageFileNames {
  /** `AccessoryInfo.<device-id>.json` — pairing: PIN, key pair, and paired controllers. */
  accessoryInfo: string;
  /** `IdentifierCache.<device-id>.json` — the UUID→AID and UUID→IID mappings. */
  identifierCache: string;
}

/**
 * The file names `hap-nodejs` uses for a bridge's HAP storage, mirroring
 * `AccessoryInfo.persistKey` / `IdentifierCache.persistKey` (v0.14): the username's
 * colons are dropped and the remainder upper-cased, so "CC:22:3D:E3:CE:F8" is stored
 * as "CC223DE3CEF8". Reimplemented here rather than imported so diagnostics do not
 * reach into `hap-nodejs` internals.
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
 * The number of paired controllers recorded in an `AccessoryInfo` file, or `null`
 * when it cannot be read. Only this count is ever surfaced: the same file holds the
 * PIN and the pairing keys, which must never be logged.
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
   *
   * @example "031-45-154"
   */
  pinCode: string;

  /**
   * Directory where HAP pairing data is persisted between restarts, created if absent.
   *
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
   * HAP bridge MAC address ("XX:XX:XX:XX:XX:XX"); must be unique on the network.
   * @default "CC:22:3D:E3:CE:F8"
   */
  username?: string;

  /**
   * Network interfaces or IP addresses to advertise mDNS on, passed to `hap-nodejs`'
   * `publish({ bind })`; undefined advertises on all interfaces. Accepts one or an array.
   */
  bind?: string | string[];

  /**
   * Maximum time, in ms, publication waits for the engine to start its device
   * sources, and then for every available, started device source to report
   * `hasEnumerated`; when it elapses the bridge publishes with the accessories it
   * has and logs the pending sources. Also the delay of the fallback timer that
   * publishes when `onEngineReady()` is never invoked; the fallback applies the
   * same gates, so a slow engine or a started source that has not enumerated
   * delays the fallback publication by at most this bound again.
   *
   * @default 20000
   */
  readyTimeoutMs?: number;

  /**
   * Days a catalogued accessory may stay absent — while its source has enumerated
   * in the current run — before its catalog entry is pruned. `0` disables pruning.
   *
   * @default 30
   */
  accessoryRetentionDays?: number;

  /**
   * @deprecated Device refresh no longer runs inside `HomekitService`; each device
   * source owns its own poll interval. This option has no effect.
   */
  pollIntervalMs?: number;

  /**
   * @deprecated Moved to engine-level configuration: pass it via
   * `createEngine({ stateToggles: [...] })`. Present here only so a caller upgrading
   * from the old location gets a clear rejection rather than a silently ignored option.
   */
  stateToggles?: StateToggleConfig[];
}

/**
 * A `ServicePlugin` that runs a HomeKit bridge: it advertises a HAP bridge via
 * `hap-nodejs` and bridges the shared `AggregateDeviceSource`'s devices into HomeKit.
 *
 * Preparation happens in `onStart()`, but publication is deferred to a readiness
 * gate: publishing a partial accessory set makes HomeKit drop and renumber
 * accessories, which destroys their room, scene, and automation assignments.
 */
export class HomekitService implements ServicePlugin {
  readonly serviceKey = HOMEKIT_SERVICE_KEY;

  private bridge: Bridge | null = null;
  /** Set to `true` only after `bridge.publish()` resolves successfully. */
  private published = false;

  /** Maps qualifiedId → CreatedAccessory (accessory + updateState fn). */
  private readonly accessories: Map<string, CreatedAccessory> = new Map();

  /** The single accessory source, constructed in `onStart()`. */
  private sources: AccessorySource[] = [];

  /** The device-catalog source, retained typed so publication can re-enumerate it. */
  private catalogSource: DeviceCatalogSource | null = null;

  /** The persisted accessory catalog, loaded in preparation and flushed on stop. */
  private catalog: HomekitAccessoryCatalog | null = null;

  /**
   * Qualified ids the catalog held when it was loaded, captured before any live
   * descriptor could be recorded, so publication can tell what it restored from disk
   * apart from what this run enumerated.
   */
  private catalogRestoredIds: ReadonlySet<string> = new Set();

  /** Publish parameters resolved during preparation, consumed by the publish task. */
  private publishTarget: { username: string; port: number } | null = null;

  /** The in-flight publication, so the engine-ready and fallback paths publish once. */
  private publishTask: Promise<void> | null = null;

  /** Fallback publication timer, armed in `onStart()` and cleared by `onEngineReady()`. */
  private readyTimer: ReturnType<typeof setTimeout> | null = null;

  /** Set by `onStop()` so a waiting publication aborts instead of racing shutdown. */
  private stopping = false;

  /**
   * The engine's device-sources-started signal, captured in `onStart()`; `null`
   * when the service runs standalone, where there is no engine phase to await.
   */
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
    // `stateToggles` moved to engine-level configuration; reject the old location
    // explicitly rather than silently ignoring it.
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

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Returns a snapshot of the current bridge state.
   * Safe to call at any time, including before `onStart`.
   */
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

  /**
   * The effective readiness and retention settings after applying defaults, so
   * callers and tests can read them without widening the wire `HomekitStatus`.
   */
  getEffectiveOptions(): { readyTimeoutMs: number; accessoryRetentionDays: number } {
    return {
      readyTimeoutMs: this.readyTimeoutMs,
      accessoryRetentionDays: this.accessoryRetentionDays,
    };
  }

  /**
   * Mounts `GET /api/homekit/status` on the shared Hono app.
   * The route is automatically protected by the `/api/*` auth middleware.
   */
  registerRoutes(app: Hono): void {
    app.get("/api/homekit/status", (c) => c.json(this.getStatus()));
  }

  // ---------------------------------------------------------------------------
  // ServicePlugin lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Prepares the bridge and starts the accessory sources, but never publishes:
   * the device surface is still being populated at this point, and publishing a
   * partial set makes HomeKit drop the accessories it does not see.
   */
  async onStart(ctx: CoreContext): Promise<void> {
    const modules = await this.loadHapModules();
    if (!modules) return;

    const persistPath = resolve(this.options.persistPath ?? "./homekit-persist");
    const username = this.options.username ?? "CC:22:3D:E3:CE:F8";

    this.stopping = false;
    this.published = false;
    this.publishTask = null;
    // The engine's phase signal, so the fallback timer cannot publish while the
    // device surface is still being constructed. A fresh stop signal per run, so a
    // bounded wait aborts as soon as shutdown starts instead of holding `onStop()`.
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
   * Lazily loads `hap-nodejs` so that simply importing `HomekitService` does not
   * evaluate the module (which checks for native crypto ciphers). Under Bun the
   * missing chacha20-poly1305 cipher is polyfilled first. Returns `null` after
   * logging when loading fails.
   */
  private async loadHapModules(): Promise<HapModules | null> {
    // Lazily load hap-nodejs so that simply importing HomekitService does not
    // evaluate the hap-nodejs module (which checks for native crypto ciphers).
    // Under Bun we polyfill the missing chacha20-poly1305 cipher first.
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

  /**
   * Configures HAP storage, loads the accessory catalog, runs startup diagnostics,
   * creates and configures the bridge, and records the publish target — without
   * publishing.
   */
  private async prepareBridge(
    persistPath: string,
    username: string,
    modules: HapModules,
  ): Promise<{ bridgeName: string; port: number }> {
    const bridgeName = this.options.bridgeName ?? "TS-Home-Automation";
    const port = this.options.port ?? 47128;

    // Configure HAP storage before creating the bridge so pairing data survives restarts.
    // Resolve to absolute path because node-persist resolves relative paths against
    // its own __dirname inside node_modules, which is often read-only in containers.
    modules.HAPStorage.setCustomStoragePath(persistPath);

    // Load the accessory catalog before anything is bridged: catalogued accessories
    // are seeded first, so the bridge advertises the accessory set HomeKit already
    // knows — with the same identifiers — even before a device source enumerates.
    this.catalog = new HomekitAccessoryCatalog(
      this.logger,
      join(persistPath, ACCESSORY_CATALOG_FILE_NAME),
    );
    await this.catalog.load();
    this.catalogRestoredIds = new Set(this.catalog.entries().map((entry) => entry.qualifiedId));

    // Diagnostics run before the bridge is created: reading HAP storage must not
    // observe files this run is about to write.
    await this.logStartupDiagnostics(persistPath, username);

    // Use the stable username (MAC address) as the UUID seed so the bridge
    // identity survives renames and remains unique per bridge instance.
    this.bridge = new modules.Bridge(bridgeName, modules.uuid.generate(bridgeUuidSeed(username)));
    // Identity durability: an accessory that is temporarily absent must never have
    // its AID/IID mapping recycled to a different accessory.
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

  /**
   * Arms the bounded, unref'd fallback timer that publishes when `onEngineReady()`
   * is never invoked, e.g. for an embedded or standalone service.
   */
  private armReadyFallback(): void {
    // An embedded or standalone service never receives `onEngineReady()`; a
    // bounded, unref'd timer keeps the bridge from staying dark without keeping
    // the host process alive. It publishes through the same gates: a slow engine
    // that has not started its device sources yet reports every source as not
    // started, so the publication first waits for the engine's phase signal (the
    // timer fires again at most `readyTimeoutMs` later), and an engine that has
    // started its sources but not enumerated them yet is waited for as well.
    // Publishing their partial inventory would make HomeKit drop the accessories
    // it does not see. A standalone service never started an aggregate source, so
    // there is no signal to await and the gate is satisfied on its first poll —
    // the bridge still publishes at about `readyTimeoutMs`.
    this.readyTimer = setTimeout(() => {
      this.readyTimer = null;
      if (this.deviceSourcesStarted) {
        // A signal was supplied, so the engine was expected to notify readiness and
        // did not: that is a genuine engine-readiness loss, worth a warning.
        this.logger.warn(
          { timeoutMs: this.readyTimeoutMs },
          "Engine readiness was never signalled — publishing the HomeKit bridge on the fallback timer",
        );
      } else {
        // No signal in the context: a standalone or embedded service, where the
        // fallback is the documented, supported path rather than a fault.
        this.logger.info(
          { timeoutMs: this.readyTimeoutMs },
          "No engine readiness signal is configured — publishing the HomeKit bridge on the fallback timer",
        );
      }
      void this.schedulePublish();
    }, this.readyTimeoutMs);
    this.readyTimer.unref?.();
  }

  /**
   * Schedules publication once the engine is ready. Returns promptly: the
   * enumeration wait runs in the publish task, so engine readiness is never
   * gated on an unavailable device source.
   */
  async onEngineReady(_ctx: CoreContext): Promise<void> {
    this.clearReadyTimer();
    void this.schedulePublish();
  }

  async onStop(): Promise<void> {
    this.stopping = true;
    // Wakes a publication waiting on the engine's phase signal; the task then sees
    // `stopping` and returns instead of holding shutdown to the full bound.
    this.signalStop?.();
    this.signalStop = null;
    this.clearReadyTimer();

    // Flushed before teardown so a debounced write from this run is never lost on a
    // graceful shutdown.
    await this.catalog?.flush();

    const bridge = this.bridge;
    // Cleared before waiting so an in-flight publish task aborts instead of
    // publishing during shutdown; the task re-checks both fields.
    this.bridge = null;

    const publishTask = this.publishTask;
    if (publishTask) await publishTask;

    await this.stopSources();
    // Sources can deliver a late notification while stopping; flush whatever that
    // recorded before the catalog is dropped.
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

  // ---------------------------------------------------------------------------
  // Startup diagnostics
  // ---------------------------------------------------------------------------

  /**
   * Reports what the bridge's identity depends on, so a lost pairing is
   * distinguishable from an accessory-identity problem: the absolute `persistPath`,
   * whether the two HAP storage files are there, and how many controllers are paired.
   *
   * Only the paired-controller count is read out of `AccessoryInfo`; the PIN and the
   * pairing keys in that file are never logged. A warn is emitted when HAP storage
   * holds no accessory information while the catalog does, which means the persist
   * path is not durable.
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

  // ---------------------------------------------------------------------------
  // Publication
  // ---------------------------------------------------------------------------

  /**
   * Start publication unless one is already running or the bridge is already
   * published, so the engine-ready path and the fallback timer publish exactly once.
   * Both paths go through the same device-sources and enumeration gates.
   */
  private schedulePublish(): Promise<void> {
    if (this.published) return Promise.resolve();
    const inFlight = this.publishTask;
    if (inFlight) return inFlight;

    const task: Promise<void> = this.publishWhenReady()
      .catch((err: unknown) => {
        // Both call sites fire-and-forget, and `onStop()` awaits this task, so it
        // must never reject.
        this.logger.error({ err }, "HomeKit publication task failed");
      })
      .finally(() => {
        if (this.publishTask === task) this.publishTask = null;
      });
    this.publishTask = task;
    return task;
  }

  /**
   * Wait for the device surface, re-enumerate it, then publish. Never rejects: a
   * failed publication is logged, torn down, and leaves `running` false, because
   * engine readiness must not depend on HomeKit.
   */
  private async publishWhenReady(): Promise<void> {
    const bridge = this.bridge;
    const target = this.publishTarget;
    if (!bridge || !target) return;

    let deviceSourcesWaitMs = 0;
    let enumerationWaitMs = 0;
    try {
      // A slow engine has not started its device sources yet, so every source
      // reports `started: false` and the enumeration gate below is trivially
      // satisfied — publishing a partial accessory set and letting HomeKit drop
      // the accessories it does not see. Wait for the engine's phase signal first.
      deviceSourcesWaitMs = await this.waitForDeviceSources();
      if (this.stopping || this.bridge !== bridge) return;

      enumerationWaitMs = await this.waitForEnumeration();
      if (this.stopping || this.bridge !== bridge) return;

      // Devices whose inventory is populated inside a source's `start()` are never
      // announced through the change subscription, so re-enumerate right before
      // publishing and add anything still missing.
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
    // Captured before pruning, so the log describes what was published rather than
    // what pruning left behind.
    const accessories = this.accessories.size;
    // Diagnostics and pruning read the device surface, whose `list()` is not guarded
    // by `AggregateDeviceSource`; a throwing source must not turn a successful
    // publication into a rejected task or break shutdown.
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

  /**
   * How many bridged accessories came from the persisted catalog rather than a live
   * enumeration: catalogued when it was loaded, and still not visible to any source.
   */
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

  /** Ids of the available, started sources that have not enumerated this run. */
  private pendingSourceIds(): string[] {
    return this.pendingSources().map((source) => source.id);
  }

  /**
   * Name the sources the gate is not waiting on because they never started, so the
   * exclusion is observable rather than silently satisfied. In-engine this reports a
   * source whose `start()` threw — the aggregate logs it as an error and omits it.
   * A standalone or embedded service that never started its aggregate reports every
   * source.
   */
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
   * Wait until the engine has started every device source, bounded by
   * `readyTimeoutMs`. Returns at once when the context carried no signal — a
   * standalone or embedded service has no engine phase to await, and its
   * aggregate was never started, so there is nothing to wait for.
   *
   * The wait also ends on `onStop()`, so shutdown never blocks on a slow engine,
   * and on the bound, so a signal that never resolves cannot leave the bridge
   * permanently dark.
   *
   * @returns the time spent waiting, in ms.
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

    // A rejected signal is treated as settled: it must not hold publication any
    // longer than the bound would.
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
   * Poll `devices.sources()` until every available, started source has enumerated,
   * or `readyTimeoutMs` elapses. Unavailable sources are ignored: they have nothing
   * to contribute this run. So are sources the aggregate never started: a source
   * that threw during `start()` can never enumerate, so waiting for it would only
   * burn the whole timeout and then name it in a warning no operator can act on.
   *
   * @returns the time spent waiting, in ms.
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
   * Prune catalog entries confirmed absent by an enumerated source and aged out past
   * `accessoryRetentionDays`, then unbridge their accessories.
   *
   * Runs once, immediately after publication: an enumeration gap during a run must
   * never delete a catalog entry, and an unavailable or unstarted source's entries
   * are never pruned because its silence is not evidence of absence.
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

  // ---------------------------------------------------------------------------
  // Internal source management
  // ---------------------------------------------------------------------------

  /**
   * Constructs the single {@link DeviceCatalogSource}. Lazily imports the
   * descriptor factory and source class so their top-level `hap-nodejs`
   * import is only evaluated once the bridge starts.
   */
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

  /**
   * Stop every started accessory source and reset bridge state after a failed
   * publication, so no poll interval or registry listener outlives the failure.
   */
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

  /**
   * Creates the {@link AccessorySink} that bridges accessories added by the
   * source onto the HAP bridge, keyed by qualified id.
   */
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
