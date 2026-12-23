/**
 * Tests for HomekitService as a source-agnostic bridge host: accessories added/removed
 * by the single `DeviceCatalogSource` are bridged/unbridged on the underlying HAP bridge,
 * keyed by qualified id. `device-catalog-source.js` is mocked wholesale.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Logger } from "pino";
import pino from "pino";

const bridged: unknown[] = [];
const unbridged: unknown[] = [];
const publishCalls: unknown[] = [];
// Ordered bridge lifecycle events, so a test can prove purge is disabled *before*
// publication rather than merely called somewhere.
const bridgeEvents: string[] = [];
// The purge flag as observed inside `publish()`, one entry per publication.
const purgeFlagAtPublish: boolean[] = [];
// Bridge constructor arguments, to prove the configured name and username seed.
const bridgeConstructs: { name: string; uuid: string }[] = [];
// Custom HAP storage paths passed to HAPStorage, in call order.
const storagePaths: string[] = [];
// When set, MockBridge.publish rejects with this error (reset per test).
let publishError: Error | null = null;
// Invoked from inside `publish()`, so a test can change device-surface behaviour for
// the post-publication tail only (reset per test).
let publishHook: (() => void) | null = null;
// Invoked from inside the Bridge constructor, so a test can observe ordering.
let onBridgeConstruct: (() => void) | null = null;

class MockBridge {
  UUID: string;
  /** Mirrors the real `Accessory` flag, which defaults to purge enabled. */
  shouldPurgeUnusedIDs = true;
  constructor(name: string, uuidStr: string) {
    this.UUID = uuidStr;
    bridgeConstructs.push({ name, uuid: uuidStr });
    onBridgeConstruct?.();
  }
  disableUnusedIDPurge() {
    this.shouldPurgeUnusedIDs = false;
    bridgeEvents.push("disableUnusedIDPurge");
  }
  addBridgedAccessory(acc: unknown) {
    bridged.push(acc);
  }
  removeBridgedAccessory(acc: unknown) {
    unbridged.push(acc);
  }
  async publish(info: unknown) {
    bridgeEvents.push("publish");
    purgeFlagAtPublish.push(this.shouldPurgeUnusedIDs);
    publishCalls.push(info);
    if (publishError) throw publishError;
    publishHook?.();
  }
  async unpublish() {}
}

// `homekit-accessory-factory.js` is transitively loaded (unused — see the
// `device-catalog-source.js` mock below) via a static
// `import { Accessory, Characteristic, Service, uuid } from "hap-nodejs"`.
// ESM validates named imports exist at link time even when never called at
// runtime, so every one of these must be present, even as an inert stand-in.
const inertProxy = new Proxy(
  {},
  { get: () => new Proxy(() => {}, { get: () => new Proxy(() => {}, {}) }) },
);

mock.module("hap-nodejs", () => ({
  Bridge: MockBridge,
  Accessory: class {},
  Service: inertProxy,
  Characteristic: inertProxy,
  HAPStorage: { setCustomStoragePath: (p: string) => storagePaths.push(p) },
  Categories: { LIGHTBULB: 5, BRIDGE: 2, SENSOR: 10, SWITCH: 8, OTHER: 1 },
  uuid: { generate: (s: string) => `uuid-${s}` },
}));

// Avoid loading the real crypto polyfill machinery.
mock.module("../src/services/homekit-crypto-polyfill.js", () => ({}));

// A fake DeviceCatalogSource: bridges one trivial fake accessory per device
// the aggregate reports, without ever calling the injected accessory
// factory — so it does not matter which hap-nodejs mock that factory's own
// (transitive, real) import happens to bind to elsewhere in the suite.
// It mirrors the real source's ordering: catalogued accessories are restored
// before live enumeration, and every bridged device is recorded into the catalog.
let accessoryCounter = 0;
/** How many times the mocked accessory source's `stop()` ran (teardown assertion). */
let catalogStops = 0;
mock.module("../src/services/homekit-sources/device-catalog-source.js", () => ({
  DeviceCatalogSource: class {
    readonly name = "device-catalog";
    private sink: { add: (id: string, acc: unknown) => void; remove: (id: string) => void } | null =
      null;
    private readonly known = new Set<string>();
    private unsubscribe: (() => void) | null = null;

    constructor(
      private readonly devices: {
        list: () => { qualifiedId: string }[];
        listVisible: () => DeviceDescriptor[];
        subscribe: (l: (d: unknown) => void) => () => void;
      },
      _visibility?: unknown,
      _logger?: unknown,
      _factory?: unknown,
      private readonly catalog?: HomekitAccessoryCatalog | null,
    ) {}

    start(sink: { add: (id: string, acc: unknown) => void; remove: (id: string) => void }) {
      this.sink = sink;
      this.restoreCatalogued();
      this.refresh();
      // Reconciliation is additive — mirroring the real `DeviceCatalogSource`:
      // a device that leaves the enumeration keeps its accessory bridged.
      this.unsubscribe = this.devices.subscribe(() => this.refresh());
    }

    /** Replay the catalog, with each accessory's catalogued UUID. */
    private restoreCatalogued() {
      for (const entry of this.catalog?.entries() ?? []) {
        if (this.known.has(entry.qualifiedId)) continue;
        this.known.add(entry.qualifiedId);
        this.sink?.add(entry.qualifiedId, {
          accessory: { UUID: entry.uuid, updateReachability: () => {} },
          updateState: () => {},
        });
      }
    }

    /** Additive only: devices an aggregate source populated inside its `start()`. */
    refresh() {
      if (!this.sink) return;
      for (const descriptor of this.devices.listVisible()) {
        if (this.known.has(descriptor.qualifiedId)) continue;
        this.known.add(descriptor.qualifiedId);
        const uuid = this.catalog?.get(descriptor.qualifiedId)?.uuid
          ? (this.catalog.get(descriptor.qualifiedId)?.uuid as string)
          : `acc-${descriptor.qualifiedId}-${accessoryCounter++}`;
        this.sink.add(descriptor.qualifiedId, {
          accessory: {
            UUID: uuid,
            updateReachability: () => {},
          },
          updateState: () => {},
        });
        this.catalog?.record(descriptor, uuid);
      }
    }

    /** The explicit removal path: a visibility hide or catalog retention pruning. */
    remove(id: string) {
      if (!this.known.delete(id)) return;
      this.sink?.remove(id);
    }

    stop() {
      catalogStops += 1;
      this.unsubscribe?.();
      this.unsubscribe = null;
      this.known.clear();
      this.sink = null;
    }
  },
}));

import { AggregateDeviceSource } from "../src/device-sources/aggregate.js";
import type {
  DeviceChangeListener,
  DeviceCommandOutcome,
  DeviceDescriptor,
  DeviceSource,
} from "../src/device-sources/device-source.js";
import { formatQualifiedId } from "../src/device-sources/qualified-id.js";
import type { DeviceVisibility } from "../src/device-visibility.js";
import {
  ACCESSORY_CATALOG_FILE_NAME,
  type HomekitAccessoryCatalog,
} from "../src/services/homekit-accessory-catalog.js";
import { HomekitService, type HomekitServiceOptions } from "../src/services/homekit-service.js";
import type { CoreContext } from "../src/services/service-plugin.js";

/** A minimal fake `DeviceVisibility` — every device is visible. */
function makeVisibility(): DeviceVisibility {
  return { isHidden: () => false } as unknown as DeviceVisibility;
}

const logger = pino({ level: "silent" });
const ctx = {} as unknown as CoreContext;

type HapModules = {
  Bridge: typeof import("hap-nodejs").Bridge;
  HAPStorage: typeof import("hap-nodejs").HAPStorage;
  uuid: typeof import("hap-nodejs").uuid;
};

/** The private startup steps and state, driven by the startup-step tests. */
interface HomekitInternals {
  loadHapModules(): Promise<HapModules | null>;
  prepareBridge(
    persistPath: string,
    username: string,
    modules: HapModules,
  ): Promise<{ bridgeName: string; port: number }>;
  startAccessorySources(): Promise<void>;
  armReadyFallback(): void;
  schedulePublish(): Promise<void>;
  bridge: unknown;
  catalog: { entries(): { qualifiedId: string }[] } | null;
  catalogRestoredIds: ReadonlySet<string>;
  catalogSource: unknown;
  sources: unknown[];
  publishTarget: { username: string; port: number } | null;
  publishTask: Promise<void> | null;
  published: boolean;
  readyTimer: ReturnType<typeof setTimeout> | null;
  deviceSourcesStarted: Promise<void> | null;
  stopping: boolean;
}

/** Poll `condition` until it holds, failing the test after `timeoutMs`. */
async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((done) => setTimeout(done, 5));
  }
}

/** Resolve after `ms`. */
function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** A pino logger that collects parsed records, so tests can assert on log content. */
function makeCapturingLogger(onRecord?: (record: Record<string, unknown>) => void): {
  logger: Logger;
  records: Record<string, unknown>[];
} {
  const records: Record<string, unknown>[] = [];
  const capturing = pino(
    { level: "debug" },
    {
      write(line: string) {
        const record = JSON.parse(line) as Record<string, unknown>;
        records.push(record);
        onRecord?.(record);
      },
    },
  );
  return { logger: capturing, records };
}

/**
 * Run `HomekitService.onStart()` in an isolated child process with probe mocks
 * and return the order in which the crypto polyfill and `hap-nodejs` load.
 */
function probeHapImportOrder(persistPath: string): string[] {
  const homekitServicePath = resolve(import.meta.dir, "../src/services/homekit-service.js");
  const aggregatePath = resolve(import.meta.dir, "../src/device-sources/aggregate.js");
  const polyfillPath = resolve(import.meta.dir, "../src/services/homekit-crypto-polyfill.js");
  const catalogSourcePath = resolve(
    import.meta.dir,
    "../src/services/homekit-sources/device-catalog-source.js",
  );
  const script = `
import { mock } from "bun:test";

const order = [];

mock.module(${JSON.stringify(polyfillPath)}, () => {
  order.push("crypto-polyfill");
  return {};
});

mock.module("hap-nodejs", () => {
  order.push("hap-nodejs");
  return {
    Bridge: class {
      addBridgedAccessory() {}
      removeBridgedAccessory() {}
      disableUnusedIDPurge() {}
      async unpublish() {}
    },
    HAPStorage: { setCustomStoragePath() {} },
    uuid: { generate: (seed) => "uuid-" + seed },
    Accessory: class {},
    Service: {},
    Characteristic: {},
    Categories: { LIGHTBULB: 5, BRIDGE: 2, SENSOR: 10, SWITCH: 8, OTHER: 1 },
  };
});

mock.module(${JSON.stringify(catalogSourcePath)}, () => ({
  DeviceCatalogSource: class {
    name = "device-catalog";
    async start() {}
    async stop() {}
  },
}));

const { HomekitService } = await import(${JSON.stringify(homekitServicePath)});
const { AggregateDeviceSource } = await import(${JSON.stringify(aggregatePath)});

const logger = {
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
};
const visibility = { isHidden: () => false };
const devices = new AggregateDeviceSource([], visibility, logger);
const svc = new HomekitService(
  logger,
  devices,
  { pinCode: "031-45-154", persistPath: ${JSON.stringify(persistPath)}, readyTimeoutMs: 1000 },
  visibility,
);
await svc.onStart({});
await svc.onStop();
console.log(JSON.stringify(order));
`;
  const result = Bun.spawnSync({
    cmd: [process.execPath, "--conditions=development", "--eval", script],
    cwd: resolve(import.meta.dir, ".."),
    env: { ...process.env },
  });
  const stdout = new TextDecoder().decode(result.stdout);
  const stderr = new TextDecoder().decode(result.stderr);
  if (result.exitCode !== 0) {
    throw new Error(`import-order probe failed: ${stderr || stdout}`);
  }
  const lastLine = stdout.trim().split("\n").at(-1) ?? "";
  return JSON.parse(lastLine) as string[];
}

/** A minimal in-memory fake DeviceSource, mirroring the aggregate test's helper. */
type FakeSource = DeviceSource & {
  emit: (descriptor: DeviceDescriptor) => void;
  setDevices: (devices: DeviceDescriptor[]) => void;
  setEnumerated: (enumerated: boolean) => void;
};

function makeFakeSource(
  id: string,
  devices: DeviceDescriptor[] = [],
  options: { available?: boolean; enumerated?: boolean; throwOnStart?: boolean } = {},
): FakeSource {
  let live = devices;
  let enumerated = options.enumerated ?? true;
  const listeners = new Set<DeviceChangeListener>();
  return {
    id,
    available: options.available ?? true,
    get hasEnumerated() {
      return enumerated;
    },
    start: () => {
      if (options.throwOnStart) throw new Error(`${id} failed to start`);
    },
    stop: () => {},
    list: () => live,
    get: (deviceId: string) => live.find((d) => d.id === deviceId),
    command: async (): Promise<DeviceCommandOutcome> => ({ status: "ok" }),
    subscribe: (listener: DeviceChangeListener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit: (descriptor: DeviceDescriptor) => {
      for (const l of listeners) l(descriptor);
    },
    setDevices: (next: DeviceDescriptor[]) => {
      live = next;
    },
    setEnumerated: (value: boolean) => {
      enumerated = value;
    },
  };
}

function makeDescriptor(source: string, id: string): DeviceDescriptor {
  return {
    source,
    id,
    qualifiedId: formatQualifiedId(source, id),
    displayName: id,
    state: {},
    capabilities: [],
    reachable: true,
    observation: { mode: "push", observedAt: Date.now() },
    hidden: false,
  };
}

/** A temporary `persistPath` for one test, holding the catalog file. */
async function makePersistPath(): Promise<string> {
  return mkdtemp(join(tmpdir(), "ts-ha-homekit-service-"));
}

// Valid UUIDs: the catalog validates the persisted format because `new Accessory()`
// asserts it.
const UUID_CATALOGUED = "00000000-0000-4000-8000-00000000b001";
const UUID_ALARM_MODE = "00000000-0000-4000-8000-00000000b002";

/** One catalog entry in the on-disk shape. */
function catalogEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    qualifiedId: "shelly:plug",
    source: "shelly",
    id: "plug",
    displayName: "office_plug",
    capabilities: [
      {
        kind: "switch",
        property: "on",
        access: { readable: true, writable: true },
        valueType: "boolean",
      },
    ],
    uuid: UUID_CATALOGUED,
    lastSeenAt: Date.now(),
    ...overrides,
  };
}

/** Seed `persistPath` with a hand-written catalog file, as a previous run would have. */
async function writeCatalogFile(
  persistPath: string,
  entries: Record<string, unknown>[],
): Promise<string> {
  const file = join(persistPath, ACCESSORY_CATALOG_FILE_NAME);
  await writeFile(file, JSON.stringify({ version: 1, entries }, null, 2), "utf-8");
  return file;
}

describe("HomekitService (source host)", () => {
  /** Per-test `persistPath`, so a catalog written by one test cannot reach another. */
  let persistPath: string;

  beforeEach(async () => {
    bridged.length = 0;
    unbridged.length = 0;
    publishCalls.length = 0;
    bridgeEvents.length = 0;
    purgeFlagAtPublish.length = 0;
    bridgeConstructs.length = 0;
    storagePaths.length = 0;
    accessoryCounter = 0;
    catalogStops = 0;
    publishError = null;
    publishHook = null;
    onBridgeConstruct = null;
    persistPath = await makePersistPath();
  });

  afterEach(async () => {
    await rm(persistPath, { recursive: true, force: true });
  });

  /** A service over `devices`, confined to this test's temporary `persistPath`. */
  function makeService(
    devices: AggregateDeviceSource,
    options: Partial<HomekitServiceOptions> = {},
    serviceLogger: Logger = logger,
  ): HomekitService {
    return new HomekitService(
      serviceLogger,
      devices,
      { pinCode: "031-45-154", persistPath, ...options },
      makeVisibility(),
    );
  }

  it("rejects the old stateToggles location, naming the new one", () => {
    const devices = new AggregateDeviceSource([], makeVisibility(), logger);
    expect(
      () =>
        new HomekitService(
          logger,
          devices,
          {
            pinCode: "031-45-154",
            stateToggles: [{ stateKey: "night_mode", name: "Night Mode" }],
          },
          makeVisibility(),
        ),
    ).toThrow(/stateToggles/);
    expect(
      () =>
        new HomekitService(
          logger,
          devices,
          {
            pinCode: "031-45-154",
            stateToggles: [{ stateKey: "night_mode", name: "Night Mode" }],
          },
          makeVisibility(),
        ),
    ).toThrow(/createEngine/);
  });

  describe("option resolution", () => {
    it("defaults readiness to 20000 ms and retention to 30 days", () => {
      const devices = new AggregateDeviceSource([], makeVisibility(), logger);
      const svc = makeService(devices);

      expect(svc.getEffectiveOptions()).toEqual({
        readyTimeoutMs: 20000,
        accessoryRetentionDays: 30,
      });
      expect(svc.getStatus().running).toBe(false);
    });

    it("keeps caller-supplied readiness and retention values", () => {
      const devices = new AggregateDeviceSource([], makeVisibility(), logger);
      const svc = makeService(devices, {
        pinCode: "031-45-154",
        readyTimeoutMs: 250,
        accessoryRetentionDays: 7,
      });

      expect(svc.getEffectiveOptions()).toEqual({
        readyTimeoutMs: 250,
        accessoryRetentionDays: 7,
      });
    });
  });

  it("Startup steps run in the preserved order", async () => {
    const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
    const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
    await devices.start();

    // Shared mocks hide dynamic-import order once hap-nodejs is cached, so probe
    // the polyfill-before-hap-nodejs ordering in an isolated child process.
    expect(probeHapImportOrder(persistPath)).toEqual(["crypto-polyfill", "hap-nodejs"]);

    let observedInternals: HomekitInternals | null = null;
    let readyTimerAtPrepared: unknown = null;
    const capturing = makeCapturingLogger((record) => {
      if (
        record.msg ===
        "HomeKit bridge prepared — publication deferred until the device surface is ready"
      ) {
        readyTimerAtPrepared = observedInternals?.readyTimer ?? null;
      }
    });
    const svc = makeService(devices, { readyTimeoutMs: 1000 }, capturing.logger);
    const internals = svc as unknown as HomekitInternals;
    observedInternals = internals;

    // Stale run state must be reset at startup, before the first await completes.
    internals.stopping = true;
    internals.published = true;
    internals.publishTask = Promise.resolve();
    await svc.onStart(ctx);

    expect(internals.stopping).toBe(false);
    expect(internals.published).toBe(false);
    expect(internals.publishTask).toBeNull();
    // The fallback timer is armed before the prepared log is emitted.
    expect(readyTimerAtPrepared).not.toBeNull();
    expect(internals.readyTimer).not.toBeNull();

    const diagnosticsIndex = capturing.records.findIndex(
      (record) => record.msg === "HomeKit HAP storage inspected at startup",
    );
    const preparedIndex = capturing.records.findIndex(
      (record) =>
        record.msg ===
        "HomeKit bridge prepared — publication deferred until the device surface is ready",
    );
    expect(diagnosticsIndex).toBeGreaterThanOrEqual(0);
    expect(preparedIndex).toBeGreaterThan(diagnosticsIndex);

    expect(capturing.records[preparedIndex]).toMatchObject({
      bridgeName: "TS-Home-Automation",
      port: 47128,
      username: "CC:22:3D:E3:CE:F8",
      readyTimeoutMs: 1000,
      accessories: 1,
      sources: ["device-catalog"],
    });

    expect(bridged).toHaveLength(1);
    expect(bridgeEvents).toEqual(["disableUnusedIDPurge"]);
    expect(publishCalls).toHaveLength(0);
    expect(svc.getStatus().running).toBe(false);

    await svc.onStop();
    await devices.stop();
  });

  it("Bridge preparation stops before publication", async () => {
    const devices = new AggregateDeviceSource([], makeVisibility(), logger);
    await writeCatalogFile(persistPath, [catalogEntry()]);
    const capturing = makeCapturingLogger();
    const resolvedPersistPath = resolve(persistPath);
    const username = "AA:BB:CC:DD:EE:01";
    let diagnosticsLoggedBeforeBridge = false;
    onBridgeConstruct = () => {
      diagnosticsLoggedBeforeBridge = capturing.records.some(
        (record) => record.msg === "HomeKit HAP storage inspected at startup",
      );
    };

    const svc = makeService(
      devices,
      { bridgeName: "Prepared HomeKit Bridge", port: 47129, username },
      capturing.logger,
    );
    const internals = svc as unknown as HomekitInternals;
    const modules = await internals.loadHapModules();
    if (!modules) throw new Error("hap-nodejs mock did not load");

    const result = await internals.prepareBridge(resolvedPersistPath, username, modules);

    expect(result).toEqual({ bridgeName: "Prepared HomeKit Bridge", port: 47129 });
    expect(storagePaths).toEqual([resolvedPersistPath]);
    expect(internals.catalog?.entries().map((entry) => entry.qualifiedId)).toEqual(["shelly:plug"]);
    expect([...internals.catalogRestoredIds]).toEqual(["shelly:plug"]);
    expect(diagnosticsLoggedBeforeBridge).toBe(true);
    expect(bridgeConstructs).toEqual([
      { name: "Prepared HomeKit Bridge", uuid: `uuid-${username}` },
    ]);
    expect(bridgeEvents).toEqual(["disableUnusedIDPurge"]);
    expect(internals.publishTarget).toEqual({ username, port: 47129 });
    expect(publishCalls).toHaveLength(0);
  });

  it("Catalog source starts through the service sink", async () => {
    const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
    const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
    const svc = makeService(devices);
    const internals = svc as unknown as HomekitInternals;
    const modules = await internals.loadHapModules();
    if (!modules) throw new Error("hap-nodejs mock did not load");
    await internals.prepareBridge(resolve(persistPath), "CC:22:3D:E3:CE:F8", modules);

    await internals.startAccessorySources();

    expect(internals.catalogSource).not.toBeNull();
    expect(internals.sources).toHaveLength(1);
    expect(internals.sources[0]).toBe(internals.catalogSource);
    // Started with the service's accessory sink: the source's device is bridged.
    expect(bridged).toHaveLength(1);
    expect(svc.getStatus().accessoryCount).toBe(1);

    await svc.onStop();
  });

  it("Fallback timer branches on the readiness signal", async () => {
    const warnDevices = new AggregateDeviceSource([], makeVisibility(), logger);
    const warnCapturing = makeCapturingLogger();
    const warnSvc = makeService(warnDevices, { readyTimeoutMs: 10 }, warnCapturing.logger);
    const warnInternals = warnSvc as unknown as HomekitInternals;
    warnInternals.deviceSourcesStarted = new Promise<void>(() => {});
    let warnLogSeenAtSchedule = false;
    warnInternals.schedulePublish = () => {
      warnLogSeenAtSchedule = warnCapturing.records.some(
        (record) =>
          record.msg ===
          "Engine readiness was never signalled — publishing the HomeKit bridge on the fallback timer",
      );
      return Promise.resolve();
    };

    warnInternals.armReadyFallback();
    const warnTimer = warnInternals.readyTimer;
    expect(warnTimer).not.toBeNull();
    expect((warnTimer as unknown as { hasRef?: () => boolean }).hasRef?.()).toBe(false);
    await waitFor(() => warnLogSeenAtSchedule && warnInternals.readyTimer === null);

    const warnRecord = warnCapturing.records.find(
      (record) =>
        record.msg ===
        "Engine readiness was never signalled — publishing the HomeKit bridge on the fallback timer",
    );
    expect(warnRecord?.level).toBe(40);
    expect(warnRecord?.timeoutMs).toBe(10);
    expect(
      warnCapturing.records.some(
        (record) =>
          record.msg ===
          "No engine readiness signal is configured — publishing the HomeKit bridge on the fallback timer",
      ),
    ).toBe(false);

    const infoDevices = new AggregateDeviceSource([], makeVisibility(), logger);
    const infoCapturing = makeCapturingLogger();
    const infoSvc = makeService(infoDevices, { readyTimeoutMs: 10 }, infoCapturing.logger);
    const infoInternals = infoSvc as unknown as HomekitInternals;
    let infoLogSeenAtSchedule = false;
    infoInternals.schedulePublish = () => {
      infoLogSeenAtSchedule = infoCapturing.records.some(
        (record) =>
          record.msg ===
          "No engine readiness signal is configured — publishing the HomeKit bridge on the fallback timer",
      );
      return Promise.resolve();
    };

    infoInternals.armReadyFallback();
    const infoTimer = infoInternals.readyTimer;
    expect(infoTimer).not.toBeNull();
    expect((infoTimer as unknown as { hasRef?: () => boolean }).hasRef?.()).toBe(false);
    await waitFor(() => infoLogSeenAtSchedule && infoInternals.readyTimer === null);

    const infoRecord = infoCapturing.records.find(
      (record) =>
        record.msg ===
        "No engine readiness signal is configured — publishing the HomeKit bridge on the fallback timer",
    );
    expect(infoRecord?.level).toBe(30);
    expect(infoRecord?.timeoutMs).toBe(10);
    expect(
      infoCapturing.records.some(
        (record) =>
          record.msg ===
          "Engine readiness was never signalled — publishing the HomeKit bridge on the fallback timer",
      ),
    ).toBe(false);
  });

  describe("deferred publication", () => {
    it("prepares without publishing, then publishes once the engine is ready", async () => {
      const devices = new AggregateDeviceSource([], makeVisibility(), logger);
      const svc = makeService(devices);

      await svc.onStart(ctx);
      expect(publishCalls).toHaveLength(0);
      expect(svc.getStatus().running).toBe(false);

      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);

      expect(publishCalls).toHaveLength(1);
      await svc.onStop();
      expect(svc.getStatus().running).toBe(false);
    });

    it("bridges accessories from the aggregate device accessor through the sink", async () => {
      const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
      await devices.start();

      const svc = makeService(devices);
      await svc.onStart(ctx);

      expect(bridged).toHaveLength(1);
      expect(svc.getStatus().running).toBe(false);

      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);

      expect(publishCalls).toHaveLength(1);
      expect(svc.getStatus().accessoryCount).toBe(1);

      await svc.onStop();
      await devices.stop();
    });

    it("bridges a device that appears after start, across every source", async () => {
      const zigbee = makeFakeSource("zigbee", []);
      const devices = new AggregateDeviceSource([zigbee], makeVisibility(), logger);
      await devices.start();

      const svc = makeService(devices);
      await svc.onStart(ctx);
      expect(bridged).toHaveLength(0);

      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);

      const descriptor = makeDescriptor("zigbee", "0xaaa");
      zigbee.setDevices([descriptor]);
      zigbee.emit(descriptor);

      expect(bridged).toHaveLength(1);
      expect(svc.getStatus().accessoryCount).toBe(1);

      await svc.onStop();
      await devices.stop();
    });

    it("publishes exactly once when the engine-ready hook is notified twice", async () => {
      const devices = new AggregateDeviceSource([], makeVisibility(), logger);
      const svc = makeService(devices);

      await svc.onStart(ctx);
      await Promise.all([svc.onEngineReady(ctx), svc.onEngineReady(ctx)]);
      await waitFor(() => svc.getStatus().running);

      expect(publishCalls).toHaveLength(1);
      await svc.onStop();
    });

    it("does not let the fallback timer publish before a started source enumerates", async () => {
      // An engine slower than `readyTimeoutMs` has already started its device sources,
      // and a source that has not enumerated yet reports a partial inventory. The
      // fallback must apply the same gate as the engine-ready path, or it publishes —
      // and prunes — against a half-built device surface.
      const zigbee = makeFakeSource("zigbee", [], { enumerated: false });
      const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
      const devices = new AggregateDeviceSource([zigbee, shelly], makeVisibility(), logger);
      await devices.start();

      const svc = makeService(devices, { readyTimeoutMs: 100 });
      await svc.onStart(ctx);

      // Past the fallback timer: the partial set (shelly only) must not be published.
      await sleep(150);
      expect(publishCalls).toHaveLength(0);
      expect(svc.getStatus().running).toBe(false);

      const descriptor = makeDescriptor("zigbee", "0xaaa");
      zigbee.setDevices([descriptor]);
      zigbee.setEnumerated(true);
      zigbee.emit(descriptor);

      await waitFor(() => svc.getStatus().running);
      // The complete set, from both sources — not the partial one seen at the timeout.
      expect(publishCalls).toHaveLength(1);
      expect(svc.getStatus().accessoryCount).toBe(2);

      await svc.onStop();
      await devices.stop();
    });

    it("publishes at the fallback timer without an extra wait when no source was started", async () => {
      // The standalone contract: an embedded service over an aggregate that was never
      // started. Every source reports `started: false`, so the gate is satisfied on its
      // first poll and the bridge still publishes at about `readyTimeoutMs`.
      const shelly = makeFakeSource("shelly", [], { enumerated: false });
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);

      const capturing = makeCapturingLogger();
      const svc = makeService(devices, { readyTimeoutMs: 120 }, capturing.logger);
      const startedAt = Date.now();
      await svc.onStart(ctx);
      await waitFor(() => svc.getStatus().running);
      const elapsedMs = Date.now() - startedAt;

      expect(publishCalls).toHaveLength(1);
      expect(elapsedMs).toBeGreaterThanOrEqual(120);
      // Waiting on the unstarted source would double this: the gate adds nothing.
      expect(elapsedMs).toBeLessThan(240);

      const published = capturing.records.find(
        (record) =>
          record.msg === "HomeKit bridge published — open the Home app and scan the PIN to pair",
      );
      expect(Number(published?.enumerationWaitMs)).toBeLessThan(50);

      // The gate decided, rather than being skipped: the unstarted source is named.
      const excluded = capturing.records.find(
        (record) =>
          record.msg ===
          "HomeKit readiness gate is not waiting on device sources that did not start",
      );
      expect(excluded?.sources).toEqual(["shelly"]);

      // A standalone service with no engine phase signal: the fallback is the
      // documented, supported path, so it is reported at info, not warn.
      const fallback = capturing.records.find(
        (record) =>
          record.msg ===
          "No engine readiness signal is configured — publishing the HomeKit bridge on the fallback timer",
      );
      expect(fallback).toBeDefined();
      expect(fallback?.level).toBe(30);
      expect(
        capturing.records.some(
          (record) =>
            record.msg ===
            "Engine readiness was never signalled — publishing the HomeKit bridge on the fallback timer",
        ),
      ).toBe(false);

      await svc.onStop();
    });

    it("publishes on the fallback timer when the engine-ready hook is never called", async () => {
      const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
      await devices.start();

      const svc = makeService(devices, { pinCode: "031-45-154", readyTimeoutMs: 10 });
      await svc.onStart(ctx);
      expect(publishCalls).toHaveLength(0);

      await waitFor(() => svc.getStatus().running);
      expect(publishCalls).toHaveLength(1);

      // A late engine-ready notification must not publish a second time.
      await svc.onEngineReady(ctx);
      await sleep(20);
      expect(publishCalls).toHaveLength(1);

      await svc.onStop();
      await devices.stop();
    });

    it("does not let the fallback timer publish after the engine-ready path", async () => {
      const devices = new AggregateDeviceSource([], makeVisibility(), logger);
      const svc = makeService(devices, { pinCode: "031-45-154", readyTimeoutMs: 10 });

      await svc.onStart(ctx);
      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);
      await sleep(30);

      expect(publishCalls).toHaveLength(1);
      await svc.onStop();
    });

    it("adds a device reported without a notification before publishing", async () => {
      const shelly = makeFakeSource("shelly", []);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
      await devices.start();

      const svc = makeService(devices);
      await svc.onStart(ctx);
      expect(bridged).toHaveLength(0);

      // A source that populates its inventory inside its own `start()` never
      // emits a change notification for it; publication re-enumerates instead.
      shelly.setDevices([makeDescriptor("shelly", "plug")]);
      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);

      expect(bridged).toHaveLength(1);
      expect(svc.getStatus().accessoryCount).toBe(1);

      await svc.onStop();
      await devices.stop();
    });
  });

  describe("device-sources gate", () => {
    it("does not let the fallback timer publish before the engine starts its device sources", async () => {
      const zigbee = makeFakeSource("zigbee", []);
      const shelly = makeFakeSource("shelly", []);
      const devices = new AggregateDeviceSource([zigbee, shelly], makeVisibility(), logger);

      let resolveDeviceSources: () => void = () => {};
      const deviceSourcesStarted = new Promise<void>((resolve) => {
        resolveDeviceSources = resolve;
      });
      const engineCtx = { deviceSourcesStarted } as unknown as CoreContext;

      const capturing = makeCapturingLogger();
      const svc = makeService(devices, { readyTimeoutMs: 100 }, capturing.logger);
      await svc.onStart(engineCtx);

      // Past the fallback timer: every source still reports `started: false`, which
      // the enumeration gate reads as "nothing to wait for". Publishing then would
      // advertise an empty surface as though it were the whole home.
      await sleep(150);
      expect(publishCalls).toHaveLength(0);
      expect(svc.getStatus().running).toBe(false);

      // The engine reaches its device-source step: the sources start, the signal
      // resolves, and the complete set is published exactly once.
      await devices.start();
      zigbee.setDevices([makeDescriptor("zigbee", "0xaaa")]);
      shelly.setDevices([makeDescriptor("shelly", "plug")]);
      resolveDeviceSources();

      await waitFor(() => svc.getStatus().running);
      expect(publishCalls).toHaveLength(1);
      expect(svc.getStatus().accessoryCount).toBe(2);

      // The wait ended because the signal resolved, not because the bound elapsed,
      // and the phase wait is reported in the publication log.
      expect(
        capturing.records.some(
          (record) =>
            record.msg ===
            "HomeKit publication proceeding before the engine started every device source",
        ),
      ).toBe(false);
      const published = capturing.records.find(
        (record) =>
          record.msg === "HomeKit bridge published — open the Home app and scan the PIN to pair",
      );
      expect(Number(published?.deviceSourcesWaitMs)).toBeGreaterThan(0);

      // A signal was supplied but the engine-ready hook never arrived, so the
      // fallback is a genuine readiness loss and is reported at warn.
      const fallback = capturing.records.find(
        (record) =>
          record.msg ===
          "Engine readiness was never signalled — publishing the HomeKit bridge on the fallback timer",
      );
      expect(fallback).toBeDefined();
      expect(fallback?.level).toBe(40);
      expect(
        capturing.records.some(
          (record) =>
            record.msg ===
            "No engine readiness signal is configured — publishing the HomeKit bridge on the fallback timer",
        ),
      ).toBe(false);

      await svc.onStop();
      await devices.stop();
    });

    it("publishes after the bound when the signal never resolves", async () => {
      const shelly = makeFakeSource("shelly", []);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);

      // A signal that never settles must not leave the bridge permanently dark.
      const engineCtx = {
        deviceSourcesStarted: new Promise<void>(() => {}),
      } as unknown as CoreContext;

      const svc = makeService(devices, { readyTimeoutMs: 100 });
      await svc.onStart(engineCtx);

      await sleep(150);
      expect(publishCalls).toHaveLength(0);

      await waitFor(() => svc.getStatus().running, 1000);
      expect(publishCalls).toHaveLength(1);

      await svc.onStop();
    });

    it("does not hold shutdown while waiting on an unresolved signal", async () => {
      const shelly = makeFakeSource("shelly", []);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);

      const engineCtx = {
        deviceSourcesStarted: new Promise<void>(() => {}),
      } as unknown as CoreContext;

      // A bound far longer than this test: only the stop signal can end the wait,
      // so a startup rollback (stopAll -> onStop) is never held to the timeout.
      const svc = makeService(devices, { readyTimeoutMs: 10_000 });
      await svc.onStart(engineCtx);
      await svc.onEngineReady(engineCtx);
      await sleep(20);

      const startedAt = Date.now();
      await svc.onStop();
      const elapsedMs = Date.now() - startedAt;

      expect(elapsedMs).toBeLessThan(1000);
      expect(publishCalls).toHaveLength(0);
      expect(svc.getStatus().running).toBe(false);
    });

    it("publishes at about readyTimeoutMs, not twice, when the context has no signal", async () => {
      const shelly = makeFakeSource("shelly", [], { enumerated: false });
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);

      const svc = makeService(devices, { readyTimeoutMs: 100 });
      const startedAt = Date.now();
      // `ctx` is a bare context: standalone embedding carries no phase signal.
      await svc.onStart(ctx);
      await waitFor(() => svc.getStatus().running);
      const elapsedMs = Date.now() - startedAt;

      expect(publishCalls).toHaveLength(1);
      expect(elapsedMs).toBeGreaterThanOrEqual(100);
      // A device-sources wait would add a second bound here.
      expect(elapsedMs).toBeLessThan(200);

      await svc.onStop();
    });
  });

  describe("unused-id purge", () => {
    it("disables unused-id purging on the bridge before it publishes", async () => {
      const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
      await devices.start();

      const svc = makeService(devices);
      await svc.onStart(ctx);

      // Preparation creates the bridge and immediately disables the purge; the
      // bridge must never be handed to hap-nodejs with its default purge enabled,
      // because `publish()` and every `/accessories` sync then drop the
      // UUID→AID mappings of absent accessories.
      expect(bridgeEvents).toEqual(["disableUnusedIDPurge"]);

      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);

      // Ordering, not just invocation: the purge was disabled before publishing,
      // and the publication itself observed the flag cleared.
      expect(bridgeEvents).toEqual(["disableUnusedIDPurge", "publish"]);
      expect(purgeFlagAtPublish).toEqual([false]);

      await svc.onStop();
      await devices.stop();
    });
  });

  describe("enumeration gate", () => {
    it("waits for an available source that has not enumerated yet", async () => {
      const zigbee = makeFakeSource("zigbee", [], { enumerated: false });
      const devices = new AggregateDeviceSource([zigbee], makeVisibility(), logger);
      await devices.start();

      const svc = makeService(devices, { pinCode: "031-45-154", readyTimeoutMs: 1000 });
      await svc.onStart(ctx);
      await svc.onEngineReady(ctx);

      await sleep(30);
      expect(publishCalls).toHaveLength(0);

      const descriptor = makeDescriptor("zigbee", "0xaaa");
      zigbee.setDevices([descriptor]);
      zigbee.setEnumerated(true);
      zigbee.emit(descriptor);

      await waitFor(() => svc.getStatus().running);
      expect(publishCalls).toHaveLength(1);
      expect(svc.getStatus().accessoryCount).toBe(1);

      await svc.onStop();
      await devices.stop();
    });

    it("publishes on the timeout and warns naming the pending sources", async () => {
      const zigbee = makeFakeSource("zigbee", [], { enumerated: false });
      const devices = new AggregateDeviceSource([zigbee], makeVisibility(), logger);
      await devices.start();

      const capturing = makeCapturingLogger();
      const svc = makeService(devices, { readyTimeoutMs: 20 }, capturing.logger);
      await svc.onStart(ctx);
      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);

      expect(publishCalls).toHaveLength(1);
      const warning = capturing.records.find(
        (record) =>
          record.msg === "HomeKit publication proceeding before every device source enumerated",
      );
      expect(warning).toBeDefined();
      expect(warning?.pendingSources).toEqual(["zigbee"]);
      expect(warning?.timeoutMs).toBe(20);

      await svc.onStop();
      await devices.stop();
    });

    it("ignores sources that are unavailable", async () => {
      const optional = makeFakeSource("shelly", [], { available: false, enumerated: false });
      const devices = new AggregateDeviceSource([optional], makeVisibility(), logger);
      await devices.start();

      const svc = makeService(devices, { pinCode: "031-45-154", readyTimeoutMs: 5000 });
      await svc.onStart(ctx);
      await svc.onEngineReady(ctx);

      await waitFor(() => svc.getStatus().running, 500);
      expect(publishCalls).toHaveLength(1);

      await svc.onStop();
      await devices.stop();
    });

    it("does not wait for a source that failed to start", async () => {
      // A source that throws in `start()` is logged and omitted by the aggregate; it
      // still reports `available: true` but can never enumerate, so the gate must not
      // wait on it, and must not name it in the timeout warning.
      const broken = makeFakeSource("broken", [], { throwOnStart: true, enumerated: false });
      const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
      const devices = new AggregateDeviceSource([broken, shelly], makeVisibility(), logger);
      await devices.start();

      const capturing = makeCapturingLogger();
      const svc = makeService(devices, { readyTimeoutMs: 1000 }, capturing.logger);
      await svc.onStart(ctx);
      await svc.onEngineReady(ctx);

      // `waitFor` fails the test if publication is held to `readyTimeoutMs`.
      await waitFor(() => svc.getStatus().running, 500);
      expect(publishCalls).toHaveLength(1);

      // Everything the healthy source produced is still published.
      expect(svc.getStatus().accessoryCount).toBe(1);

      const timeoutWarning = capturing.records.find(
        (record) =>
          record.msg === "HomeKit publication proceeding before every device source enumerated",
      );
      expect(timeoutWarning).toBeUndefined();

      const published = capturing.records.find(
        (record) =>
          record.msg === "HomeKit bridge published — open the Home app and scan the PIN to pair",
      );
      expect(published?.pendingSources).toEqual([]);
      expect(Number(published?.enumerationWaitMs)).toBeLessThan(1000);

      // Not waiting on it is a decision, not silence: it is named as excluded.
      const excluded = capturing.records.find(
        (record) =>
          record.msg ===
          "HomeKit readiness gate is not waiting on device sources that did not start",
      );
      expect(excluded?.sources).toEqual(["broken"]);

      await svc.onStop();
      await devices.stop();
    });

    it("still waits for a healthy source that has not enumerated, then publishes everything", async () => {
      const broken = makeFakeSource("broken", [], { throwOnStart: true });
      const zigbee = makeFakeSource("zigbee", [], { enumerated: false });
      const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
      const devices = new AggregateDeviceSource([broken, zigbee, shelly], makeVisibility(), logger);
      await devices.start();

      const capturing = makeCapturingLogger();
      const svc = makeService(devices, { readyTimeoutMs: 5000 }, capturing.logger);
      await svc.onStart(ctx);
      await svc.onEngineReady(ctx);

      await sleep(30);
      expect(publishCalls).toHaveLength(0);

      const descriptor = makeDescriptor("zigbee", "0xaaa");
      zigbee.setDevices([descriptor]);
      zigbee.setEnumerated(true);
      zigbee.emit(descriptor);

      await waitFor(() => svc.getStatus().running, 500);
      expect(publishCalls).toHaveLength(1);

      // The healthy source's device and the late-enumerating source's device.
      expect(svc.getStatus().accessoryCount).toBe(2);

      const published = capturing.records.find(
        (record) =>
          record.msg === "HomeKit bridge published — open the Home app and scan the PIN to pair",
      );
      expect(published?.pendingSources).toEqual([]);

      await svc.onStop();
      await devices.stop();
    });
  });

  describe("persisted accessory catalog", () => {
    it("restores catalogued accessories before publishing on a cold start", async () => {
      await writeCatalogFile(persistPath, [catalogEntry()]);

      // A cold start: the aggregate is available and enumerated but yields nothing.
      const shelly = makeFakeSource("shelly", []);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
      await devices.start();

      const svc = makeService(devices, { readyTimeoutMs: 50 });
      await svc.onStart(ctx);

      // Restored during preparation, not after publication, carrying the
      // catalogued UUID rather than a freshly derived one.
      expect(publishCalls).toHaveLength(0);
      expect(bridged).toHaveLength(1);
      expect((bridged[0] as { UUID: string }).UUID).toBe(UUID_CATALOGUED);

      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);

      // Still the catalogued accessory set, published inside readyTimeoutMs.
      expect(publishCalls).toHaveLength(1);
      expect(svc.getStatus().accessoryCount).toBe(1);

      await svc.onStop();
      await devices.stop();
    });

    it("flushes a debounced catalog write on stop", async () => {
      const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
      await devices.start();

      const svc = makeService(devices);
      await svc.onStart(ctx);

      const file = join(persistPath, ACCESSORY_CATALOG_FILE_NAME);
      // Recorded while bridging, but still inside the debounce window.
      await expect(readFile(file, "utf-8")).rejects.toThrow();

      await svc.onStop();

      const persisted = JSON.parse(await readFile(file, "utf-8")) as {
        entries: { qualifiedId: string; uuid: string }[];
      };
      expect(persisted.entries.map((entry) => entry.qualifiedId)).toEqual(["shelly:plug"]);
      expect(persisted.entries[0]?.uuid).toMatch(/^acc-shelly:plug-/);

      await devices.stop();
    });

    it("does not prune a catalogued entry when its source never started", async () => {
      await writeCatalogFile(persistPath, [
        catalogEntry({ lastSeenAt: Date.now() - 40 * 86_400_000 }),
      ]);

      // A standalone/embedded service: the aggregate was never started, so its source
      // reports `available` — even `hasEnumerated` — with an empty list. Its silence is
      // not evidence of absence, so the restored entry must survive publication.
      const shelly = makeFakeSource("shelly", []);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);

      const svc = makeService(devices, { readyTimeoutMs: 20, accessoryRetentionDays: 30 });
      await svc.onStart(ctx);
      await waitFor(() => svc.getStatus().running);

      expect(unbridged).toHaveLength(0);
      expect(svc.getStatus().accessoryCount).toBe(1);

      await svc.onStop();

      const file = join(persistPath, ACCESSORY_CATALOG_FILE_NAME);
      const persisted = JSON.parse(await readFile(file, "utf-8")) as { entries: unknown[] };
      expect(persisted.entries).toHaveLength(1);
    });

    it("prunes aged entries after publication and unbridges their accessories", async () => {
      await writeCatalogFile(persistPath, [
        catalogEntry({ lastSeenAt: Date.now() - 40 * 86_400_000 }),
      ]);

      // The source is available and has enumerated, and no longer reports the device.
      const shelly = makeFakeSource("shelly", []);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
      await devices.start();

      const svc = makeService(devices, { accessoryRetentionDays: 30 });
      await svc.onStart(ctx);
      expect(bridged).toHaveLength(1);

      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);

      expect(unbridged).toHaveLength(1);
      expect(svc.getStatus().accessoryCount).toBe(0);

      await svc.onStop();

      const file = join(persistPath, ACCESSORY_CATALOG_FILE_NAME);
      const persisted = JSON.parse(await readFile(file, "utf-8")) as { entries: unknown[] };
      expect(persisted.entries).toEqual([]);

      await devices.stop();
    });
  });

  describe("startup diagnostics", () => {
    // The names are written out literally (colons dropped, upper-cased) so the test
    // pins hap-nodejs' own convention rather than restating the implementation.
    const accessoryInfoFile = (persistPath: string): string =>
      join(persistPath, "AccessoryInfo.CC223DE3CEF8.json");
    const identifierCacheFile = (persistPath: string): string =>
      join(persistPath, "IdentifierCache.CC223DE3CEF8.json");

    it("logs the absolute persist path, HAP storage presence, and paired controllers", async () => {
      await writeFile(
        accessoryInfoFile(persistPath),
        JSON.stringify({
          pincode: "031-45-154",
          signSk: "secret-signing-key",
          pairedClients: { "controller-a": "public-key-a", "controller-b": "public-key-b" },
        }),
        "utf-8",
      );
      await writeFile(identifierCacheFile(persistPath), JSON.stringify({ cache: {} }), "utf-8");

      const devices = new AggregateDeviceSource([], makeVisibility(), logger);
      const capturing = makeCapturingLogger();
      const svc = makeService(devices, {}, capturing.logger);
      await svc.onStart(ctx);

      const startup = capturing.records.find(
        (record) => record.msg === "HomeKit HAP storage inspected at startup",
      );
      expect(startup).toBeDefined();
      // The absolute path is what tells an operator which volume HomeKit reads.
      expect(startup?.persistPath).toBe(persistPath);
      expect(startup?.accessoryInfoFound).toBe(true);
      expect(startup?.identifierCacheFound).toBe(true);
      expect(startup?.pairedControllers).toBe(2);
      expect(startup?.catalogEntries).toBe(0);

      // The PIN and the pairing keys stay out of the log entirely.
      const serialized = JSON.stringify(startup);
      expect(serialized).not.toContain("031-45-154");
      expect(serialized).not.toContain("secret-signing-key");
      expect(serialized).not.toContain("public-key-a");

      await svc.onStop();
    });

    it("reports missing HAP storage without throwing or warning", async () => {
      const devices = new AggregateDeviceSource([], makeVisibility(), logger);
      const capturing = makeCapturingLogger();
      const svc = makeService(devices, {}, capturing.logger);

      await expect(svc.onStart(ctx)).resolves.toBeUndefined();

      const startup = capturing.records.find(
        (record) => record.msg === "HomeKit HAP storage inspected at startup",
      );
      expect(startup?.accessoryInfoFound).toBe(false);
      expect(startup?.identifierCacheFound).toBe(false);
      expect(startup?.pairedControllers).toBeNull();

      // An empty catalog means a fresh install, not a lost pairing — no warning.
      expect(
        capturing.records.some(
          (record) =>
            record.level === 40 && String(record.msg).includes("persist path may not be durable"),
        ),
      ).toBe(false);

      await svc.onStop();
    });

    it("counts a malformed AccessoryInfo as present but unreadable", async () => {
      await writeFile(accessoryInfoFile(persistPath), "{not json", "utf-8");

      const devices = new AggregateDeviceSource([], makeVisibility(), logger);
      const capturing = makeCapturingLogger();
      const svc = makeService(devices, {}, capturing.logger);

      await expect(svc.onStart(ctx)).resolves.toBeUndefined();

      const startup = capturing.records.find(
        (record) => record.msg === "HomeKit HAP storage inspected at startup",
      );
      expect(startup?.accessoryInfoFound).toBe(true);
      expect(startup?.identifierCacheFound).toBe(false);
      expect(startup?.pairedControllers).toBeNull();

      await svc.onStop();
    });

    it("warns that the persist path may not be durable when HAP storage is empty", async () => {
      await writeCatalogFile(persistPath, [catalogEntry()]);

      // A catalogued accessory but no HAP storage: the persist path was replaced,
      // remounted, or never durable — the operator needs the absolute path to check.
      const devices = new AggregateDeviceSource([], makeVisibility(), logger);
      const capturing = makeCapturingLogger();
      const svc = makeService(devices, {}, capturing.logger);
      await svc.onStart(ctx);

      const warning = capturing.records.find(
        (record) =>
          record.level === 40 && String(record.msg).includes("persist path may not be durable"),
      );
      expect(warning).toBeDefined();
      expect(warning?.persistPath).toBe(persistPath);
      expect(warning?.catalogEntries).toBe(1);
      expect(warning?.identifierCacheFound).toBe(false);

      await svc.onStop();
    });
  });

  describe("publication diagnostics", () => {
    it("logs the accessory and catalog-restored counts at publication", async () => {
      await writeCatalogFile(persistPath, [
        catalogEntry(),
        catalogEntry({
          qualifiedId: "state:alarm_mode",
          source: "state",
          id: "alarm_mode",
          displayName: "Alarm Mode",
          uuid: UUID_ALARM_MODE,
        }),
      ]);

      // A cold start: no device source yields anything, so both accessories can
      // only have come from the catalog.
      const shelly = makeFakeSource("shelly", []);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
      await devices.start();

      const capturing = makeCapturingLogger();
      const svc = makeService(devices, { readyTimeoutMs: 50 }, capturing.logger);
      await svc.onStart(ctx);
      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);

      const published = capturing.records.find(
        (record) =>
          record.msg === "HomeKit bridge published — open the Home app and scan the PIN to pair",
      );
      expect(published?.accessories).toBe(2);
      expect(published?.restoredFromCatalog).toBe(2);
      expect(typeof published?.enumerationWaitMs).toBe("number");
      expect(published?.pendingSources).toEqual([]);

      await svc.onStop();
      await devices.stop();
    });

    it("does not report a live-enumerated accessory as catalog-restored", async () => {
      await writeCatalogFile(persistPath, [catalogEntry()]);

      const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
      const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
      await devices.start();

      const capturing = makeCapturingLogger();
      const svc = makeService(devices, {}, capturing.logger);
      await svc.onStart(ctx);
      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);

      const published = capturing.records.find(
        (record) =>
          record.msg === "HomeKit bridge published — open the Home app and scan the PIN to pair",
      );
      expect(published?.accessories).toBe(1);
      expect(published?.restoredFromCatalog).toBe(0);

      await svc.onStop();
      await devices.stop();
    });

    it("names the pending sources and elapsed wait in the publication log", async () => {
      const zigbee = makeFakeSource("zigbee", [], { enumerated: false });
      const devices = new AggregateDeviceSource([zigbee], makeVisibility(), logger);
      await devices.start();

      const capturing = makeCapturingLogger();
      const svc = makeService(devices, { readyTimeoutMs: 20 }, capturing.logger);
      await svc.onStart(ctx);
      await svc.onEngineReady(ctx);
      await waitFor(() => svc.getStatus().running);

      const published = capturing.records.find(
        (record) =>
          record.msg === "HomeKit bridge published — open the Home app and scan the PIN to pair",
      );
      // One entry with the pending source, the elapsed wait, and the published count.
      expect(published?.pendingSources).toEqual(["zigbee"]);
      expect(published?.accessories).toBe(0);
      expect(Number(published?.enumerationWaitMs)).toBeGreaterThanOrEqual(20);

      await svc.onStop();
      await devices.stop();
    });
  });

  it("keeps an absent device's accessory bridged and never bridges it twice", async () => {
    const zigbee = makeFakeSource("zigbee", [makeDescriptor("zigbee", "0xaaa")]);
    const devices = new AggregateDeviceSource([zigbee], makeVisibility(), logger);
    await devices.start();

    const svc = makeService(devices);
    await svc.onStart(ctx);
    expect(bridged).toHaveLength(1);

    // The device leaves the enumeration — a transient Zigbee2MQTT gap — and a
    // change on another (still-present) device triggers reconciliation.
    zigbee.setDevices([]);
    zigbee.emit(makeDescriptor("zigbee", "0xaaa"));

    // Absence is not removal: the accessory stays bridged (now permanently, until
    // it is hidden or its catalog entry ages out) and HomeKit never sees it go.
    expect(unbridged).toHaveLength(0);
    expect(bridged).toHaveLength(1);
    expect(svc.getStatus().accessoryCount).toBe(1);

    // If it reappears, it must not be bridged a second time.
    zigbee.setDevices([makeDescriptor("zigbee", "0xaaa")]);
    zigbee.emit(makeDescriptor("zigbee", "0xaaa"));
    expect(bridged).toHaveLength(1);

    await svc.onStop();
    await devices.stop();
  });

  it("keeps publication and shutdown intact when a source's list() throws after publishing", async () => {
    let failList = false;
    const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
    const underlyingList = shelly.list;
    shelly.list = () => {
      if (failList) throw new Error("enumeration exploded");
      return underlyingList();
    };

    const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
    await devices.start();

    const capturing = makeCapturingLogger();
    const svc = makeService(devices, {}, capturing.logger);
    // The main publication path enumerates before `publish()`; only the
    // post-publication diagnostics and pruning must see a throwing source.
    publishHook = () => {
      failList = true;
    };

    await svc.onStart(ctx);
    await svc.onEngineReady(ctx);
    await waitFor(() => svc.getStatus().running);

    expect(publishCalls).toHaveLength(1);
    expect(svc.getStatus().running).toBe(true);
    const error = capturing.records.find(
      (record) =>
        record.level === 50 &&
        String(record.msg).includes("post-publication diagnostics or pruning failed"),
    );
    expect(error).toBeDefined();

    // The publish task never rejects, so shutdown is not poisoned by the tail.
    await expect(svc.onStop()).resolves.toBeUndefined();
    await devices.stop();
  });

  it("tears down started sources when publication fails", async () => {
    const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
    const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
    await devices.start();

    const svc = makeService(devices, { readyTimeoutMs: 20 });
    publishError = new Error("publish failed");

    await svc.onStart(ctx);
    // Publication failures never reject engine readiness.
    await expect(svc.onEngineReady(ctx)).resolves.toBeUndefined();

    await waitFor(() => catalogStops === 1);

    const status = svc.getStatus();
    expect(status.running).toBe(false);
    expect(status.accessoryCount).toBe(0);
    expect(publishCalls).toHaveLength(1);

    // No fallback timer or retry survives the teardown.
    await sleep(40);
    expect(publishCalls).toHaveLength(1);

    await expect(svc.onStop()).resolves.toBeUndefined();
    await devices.stop();
  });

  it("clears accessories and unpublishes on stop", async () => {
    const shelly = makeFakeSource("shelly", [makeDescriptor("shelly", "plug")]);
    const devices = new AggregateDeviceSource([shelly], makeVisibility(), logger);
    await devices.start();

    const svc = makeService(devices);
    await svc.onStart(ctx);
    await svc.onEngineReady(ctx);
    await waitFor(() => svc.getStatus().running);

    await svc.onStop();
    expect(svc.getStatus().running).toBe(false);
    expect(svc.getStatus().accessoryCount).toBe(0);

    await devices.stop();
  });
});

describe("HomekitService source comments", () => {
  const sourcePath = resolve(import.meta.dir, "../src/services/homekit-service.ts");

  it("keeps comments compact with no section banners (scenario: Comment Cleanup Scope)", async () => {
    const source = await readFile(sourcePath, "utf-8");
    const blocks = source.match(/\/\*\*[\s\S]*?\*\//g) ?? [];
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block.split("\n").length).toBeLessThanOrEqual(4);
    }
    expect(source).not.toMatch(/\/\/ -{5,}/);
  });

  it("preserves invariants and markers (scenario: Preserved Invariants and Markers)", async () => {
    const source = await readFile(sourcePath, "utf-8");
    expect(source).toMatch(/PIN and pairing keys, which are never logged/);
    expect(source).toMatch(/bridge identity survives renames/);
    expect(source).toContain("disableUnusedIDPurge");
    expect(source).toMatch(/@example "031-45-154"/);
    expect(source).toMatch(/@default "\.\/homekit-persist"/);
    expect(source).toContain("@deprecated");
    expect(source).toMatch(/is often read-only in containers/);
  });

  it("keeps @internal on HomekitService (scenario: Markers and directives survive)", async () => {
    const source = await readFile(sourcePath, "utf-8");
    expect(source).toMatch(/\/\*\*[\s\S]*?@internal[\s\S]*?\*\/\nexport class HomekitService/);
  });
});
