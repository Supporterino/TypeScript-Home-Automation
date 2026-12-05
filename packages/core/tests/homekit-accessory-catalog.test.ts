/**
 * Unit tests for the persisted HomeKit accessory catalog: durability (atomic,
 * debounced, backup-recovering), identity freezing on `record()`, and the retention
 * rules that decide when an entry may be pruned.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@ts-ha/shared";
import type { Logger } from "pino";
import pino from "pino";
import type { DeviceSourceStatus } from "../src/device-sources/aggregate.js";
import type { DeviceDescriptor } from "../src/device-sources/device-source.js";
import type { CatalogEntry } from "../src/services/homekit-accessory-catalog.js";
import {
  ACCESSORY_CATALOG_FILE_NAME,
  capabilityFingerprint,
  HomekitAccessoryCatalog,
} from "../src/services/homekit-accessory-catalog.js";

const logger = pino({ level: "silent" });
const MS_PER_DAY = 86_400_000;

// Realistic, valid UUIDs: the catalog validates the persisted format because
// `new Accessory()` asserts it.
const UUID_PERSISTED = "00000000-0000-4000-8000-00000000a001";
const UUID_PLUG = "00000000-0000-4000-8000-00000000a002";
const UUID_LAMP = "00000000-0000-4000-8000-00000000a003";
const UUID_DERIVED_DIFFERENTLY = "00000000-0000-4000-8000-00000000a004";

let dir: string;
let filePath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ts-ha-accessory-catalog-"));
  filePath = join(dir, ACCESSORY_CATALOG_FILE_NAME);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A fresh switch capability, so catalogs never share a mutable capabilities array. */
function switchCapability(): Capability {
  return {
    kind: "switch",
    property: "on",
    access: { readable: true, writable: true },
    valueType: "boolean",
  };
}

function makeDescriptor(overrides: Partial<DeviceDescriptor> = {}): DeviceDescriptor {
  return {
    source: "shelly",
    id: "plug",
    qualifiedId: "shelly:plug",
    displayName: "office_plug",
    state: {},
    capabilities: [switchCapability()],
    reachable: true,
    observation: { mode: "push", observedAt: Date.now() },
    hidden: false,
    ...overrides,
  };
}

/** A catalogued entry, for seeding a hand-written file. */
function makeEntry(overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    qualifiedId: "shelly:plug",
    source: "shelly",
    id: "plug",
    displayName: "office_plug",
    capabilities: [switchCapability()],
    uuid: UUID_PERSISTED,
    lastSeenAt: Date.now(),
    ...overrides,
  };
}

/** Write a catalog file directly, as an operator editing it by hand would. */
async function writeCatalog(path: string, entries: unknown[]): Promise<void> {
  await writeFile(path, JSON.stringify({ version: 1, entries }, null, 2), "utf-8");
}

function sourceStatus(id: string, overrides: Partial<DeviceSourceStatus> = {}): DeviceSourceStatus {
  return { id, available: true, started: true, hasEnumerated: true, ...overrides };
}

/** Resolve after `ms`. */
function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** A pino logger that collects parsed records, so tests can assert on log content. */
function makeCapturingLogger(): { logger: Logger; records: Record<string, unknown>[] } {
  const records: Record<string, unknown>[] = [];
  const capturing = pino(
    { level: "debug" },
    {
      write(line: string) {
        records.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  );
  return { logger: capturing, records };
}

describe("HomekitAccessoryCatalog persistence", () => {
  it("round-trips entries through an atomically written file", async () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    catalog.record(makeDescriptor(), UUID_PLUG);
    catalog.record(
      makeDescriptor({ id: "lamp", qualifiedId: "shelly:lamp", displayName: "lamp" }),
      UUID_LAMP,
    );
    await catalog.flush();

    const raw = JSON.parse(await readFile(filePath, "utf-8")) as {
      version: number;
      entries: CatalogEntry[];
    };
    expect(raw.version).toBe(1);
    expect(raw.entries).toHaveLength(2);
    expect(raw.entries[0]).toEqual({
      qualifiedId: "shelly:plug",
      source: "shelly",
      id: "plug",
      displayName: "office_plug",
      capabilities: [switchCapability()],
      uuid: UUID_PLUG,
      lastSeenAt: expect.any(Number),
    });

    const reloaded = new HomekitAccessoryCatalog(logger, filePath);
    await reloaded.load();
    expect(reloaded.entries()).toEqual(catalog.entries());
  });

  it("creates the parent directory when it does not exist", async () => {
    const nested = join(dir, "homekit-persist", "nested", ACCESSORY_CATALOG_FILE_NAME);
    const catalog = new HomekitAccessoryCatalog(logger, nested);
    catalog.record(makeDescriptor(), UUID_PLUG);

    await catalog.flush();

    const raw = JSON.parse(await readFile(nested, "utf-8")) as { entries: CatalogEntry[] };
    expect(raw.entries).toHaveLength(1);
  });

  it("debounces a write to the configured window", async () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath, { debounceMs: 5 });
    catalog.record(makeDescriptor(), UUID_PLUG);

    await expect(readFile(filePath, "utf-8")).rejects.toThrow();

    // The debounce fires well inside this window.
    await sleep(100);
    const raw = JSON.parse(await readFile(filePath, "utf-8")) as { entries: CatalogEntry[] };
    expect(raw.entries).toHaveLength(1);
  });

  it("writes immediately from flush() and cancels the pending timer", async () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath, { debounceMs: 60_000 });
    catalog.record(makeDescriptor(), UUID_PLUG);

    await catalog.flush();

    const raw = JSON.parse(await readFile(filePath, "utf-8")) as { entries: CatalogEntry[] };
    expect(raw.entries).toHaveLength(1);
    expect(catalog.has("shelly:plug")).toBe(true);
  });

  it("falls back to the backup when the primary file is corrupt", async () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    catalog.record(makeDescriptor(), UUID_PLUG);
    await catalog.flush();
    // A second write makes the first snapshot the `.bak` copy.
    catalog.record(
      makeDescriptor({ id: "lamp", qualifiedId: "shelly:lamp", displayName: "lamp" }),
      UUID_LAMP,
    );
    await catalog.flush();

    await writeFile(filePath, "{ this is not json", "utf-8");

    const recovered = new HomekitAccessoryCatalog(logger, filePath);
    await expect(recovered.load()).resolves.toBeUndefined();

    expect(recovered.entries()).toHaveLength(1);
    expect(recovered.get("shelly:plug")?.uuid).toBe(UUID_PLUG);
  });

  it("starts empty when both the primary and the backup are corrupt", async () => {
    await writeFile(filePath, "{ not json", "utf-8");
    await writeFile(`${filePath}.bak`, "{ not json either", "utf-8");

    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    await expect(catalog.load()).resolves.toBeUndefined();
    expect(catalog.entries()).toEqual([]);
  });

  it("starts empty when no file exists", async () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    await catalog.load();
    expect(catalog.entries()).toEqual([]);
  });

  it("drops only invalid entries from a hand-edited file", async () => {
    const capturing = makeCapturingLogger();
    const valid = makeEntry();
    await writeCatalog(filePath, [
      valid,
      { qualifiedId: "shelly:broken" },
      {
        ...makeEntry({ qualifiedId: "shelly:bad-caps" }),
        capabilities: [{ kind: "switch" }],
      },
    ]);

    const catalog = new HomekitAccessoryCatalog(capturing.logger, filePath);
    await catalog.load();

    expect(catalog.entries()).toEqual([valid]);
    const warning = capturing.records.find(
      (record) =>
        record.msg ===
        "Skipping malformed HomeKit accessory catalog entries — starting without them",
    );
    expect(warning?.dropped).toBe(2);
  });

  it("A malformed capability is skipped and the rest load", async () => {
    const capturing = makeCapturingLogger();
    const valid = makeEntry();
    await writeCatalog(filePath, [
      valid,
      {
        ...makeEntry({ qualifiedId: "shelly:bad-caps" }),
        capabilities: [{ kind: "switch" }],
      },
    ]);

    const catalog = new HomekitAccessoryCatalog(capturing.logger, filePath);
    await catalog.load();

    expect(catalog.entries()).toEqual([valid]);
    const warning = capturing.records.find(
      (record) =>
        record.msg ===
        "Skipping malformed HomeKit accessory catalog entries — starting without them",
    );
    expect(warning?.dropped).toBe(1);
  });

  it("restores nested feature capabilities and unknown keys unchanged", async () => {
    const persistedCapability = {
      kind: "composite",
      access: { readable: true, writable: false },
      valueType: "composite",
      vendorRank: 7, // unknown top-level capability key
      features: [
        {
          kind: "numeric",
          property: "power",
          access: { readable: true, writable: false },
          valueType: "numeric",
          range: { min: 0, max: 100 },
        },
        {
          kind: "boolean",
          property: "on",
          access: { readable: true, writable: true },
          valueType: "boolean",
          vendorFlag: "kept", // unknown nested key
        },
      ],
    } satisfies Capability & Record<string, unknown>;
    const entry = makeEntry({ capabilities: [persistedCapability] });
    await writeCatalog(filePath, [entry]);

    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    await catalog.load();

    const restored = catalog.get("shelly:plug");
    expect(restored?.capabilities).toEqual([persistedCapability]);
    expect(capabilityFingerprint(restored?.capabilities ?? [])).toBe(
      capabilityFingerprint([persistedCapability]),
    );
  });

  it("skips an entry whose uuid is not a valid UUID", async () => {
    const capturing = makeCapturingLogger();
    const valid = makeEntry({ qualifiedId: "shelly:lamp", id: "lamp", uuid: UUID_LAMP });
    await writeCatalog(filePath, [makeEntry({ uuid: "not-a-uuid" }), valid]);

    const catalog = new HomekitAccessoryCatalog(capturing.logger, filePath);
    await catalog.load();

    // A hand-edited typo must drop only its own entry: `new Accessory()` asserts the
    // UUID, so loading it would abort startup.
    expect(catalog.entries()).toEqual([valid]);
    const warning = capturing.records.find(
      (record) =>
        record.msg ===
        "Skipping malformed HomeKit accessory catalog entries — starting without them",
    );
    expect(warning?.dropped).toBe(1);
  });

  it("keeps one entry and logs a duplicate UUID collision", async () => {
    const capturing = makeCapturingLogger();
    const sharedUuid = "123e4567-e89b-42d3-a456-426614174000";
    const kept = makeEntry({ uuid: sharedUuid });
    const skipped = makeEntry({ qualifiedId: "shelly:lamp", id: "lamp", uuid: sharedUuid });
    await writeCatalog(filePath, [kept, skipped]);

    const catalog = new HomekitAccessoryCatalog(capturing.logger, filePath);
    await catalog.load();

    expect(catalog.entries()).toEqual([kept]);
    const collision = capturing.records.find(
      (record) =>
        record.msg === "HomeKit accessory catalog has a duplicate UUID — keeping the first entry",
    );
    expect(collision?.uuid).toBe(sharedUuid);
    expect(collision?.kept).toBe("shelly:plug");
    expect(collision?.skipped).toBe("shelly:lamp");
  });

  it("treats a structurally invalid file as corrupt and recovers from the backup", async () => {
    await writeCatalog(`${filePath}.bak`, [makeEntry()]);
    await writeFile(filePath, JSON.stringify({ version: 1, entries: {} }), "utf-8");

    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    await catalog.load();

    expect(catalog.get("shelly:plug")?.uuid).toBe(UUID_PERSISTED);
  });
});

describe("HomekitAccessoryCatalog record(), touch(), and remove()", () => {
  it("freezes an existing entry's UUID while refreshing the rest", async () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    const first = catalog.record(makeDescriptor(), UUID_PLUG);
    expect(first).toEqual({ uuid: UUID_PLUG, isNew: true, capabilitiesChanged: false });
    const firstSeenAt = catalog.get("shelly:plug")?.lastSeenAt ?? 0;

    const renamed = makeDescriptor({
      displayName: "Renamed plug",
      capabilities: [
        switchCapability(),
        {
          kind: "numeric",
          property: "power",
          access: { readable: true, writable: false },
          valueType: "numeric",
        },
      ],
    });
    const second = catalog.record(renamed, UUID_DERIVED_DIFFERENTLY);

    expect(second).toEqual({
      uuid: UUID_PLUG,
      isNew: false,
      capabilitiesChanged: true,
    });
    const entry = catalog.get("shelly:plug");
    expect(entry?.uuid).toBe(UUID_PLUG);
    expect(entry?.displayName).toBe("Renamed plug");
    expect(entry?.capabilities).toEqual(renamed.capabilities);
    expect(entry?.lastSeenAt).toBeGreaterThanOrEqual(firstSeenAt);

    await catalog.flush();
    const reloaded = new HomekitAccessoryCatalog(logger, filePath);
    await reloaded.load();
    expect(reloaded.get("shelly:plug")?.uuid).toBe(UUID_PLUG);
  });

  it("reports an unchanged capability fingerprint", () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    catalog.record(makeDescriptor(), UUID_PLUG);

    const again = catalog.record(makeDescriptor(), UUID_PLUG);

    expect(again.capabilitiesChanged).toBe(false);
    expect(again.isNew).toBe(false);
  });

  it("advances lastSeenAt on touch without refreshing identity", async () => {
    const seenAt = Date.now() - 5 * MS_PER_DAY;
    await writeCatalog(filePath, [makeEntry({ lastSeenAt: seenAt })]);

    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    await catalog.load();
    catalog.touch("shelly:plug");

    const entry = catalog.get("shelly:plug");
    expect(entry?.lastSeenAt).toBeGreaterThan(seenAt);
    expect(entry?.uuid).toBe(UUID_PERSISTED);

    await catalog.flush();
    const reloaded = new HomekitAccessoryCatalog(logger, filePath);
    await reloaded.load();
    expect(reloaded.get("shelly:plug")?.lastSeenAt).toBe(entry?.lastSeenAt as number);
  });

  it("ignores a touch for an uncatalogued device", () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    expect(() => catalog.touch("shelly:unknown")).not.toThrow();
    expect(catalog.entries()).toEqual([]);
  });

  it("does not rewrite the file for an observation alone inside the persist interval", async () => {
    const seenAt = Date.now() - 60_000;
    await writeCatalog(filePath, [makeEntry({ lastSeenAt: seenAt })]);
    const catalog = new HomekitAccessoryCatalog(logger, filePath, { debounceMs: 5 });
    await catalog.load();

    catalog.touch("shelly:plug");
    await sleep(50);

    const raw = JSON.parse(await readFile(filePath, "utf-8")) as { entries: CatalogEntry[] };
    expect(raw.entries[0]?.lastSeenAt).toBe(seenAt);

    // An explicit flush always writes the newest observation.
    await catalog.flush();
    const flushed = JSON.parse(await readFile(filePath, "utf-8")) as { entries: CatalogEntry[] };
    expect(flushed.entries[0]?.lastSeenAt).toBeGreaterThan(seenAt);
  });

  it("does write the file when a new device is catalogued", async () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath, { debounceMs: 5 });
    catalog.record(makeDescriptor(), UUID_PLUG);
    await catalog.flush();

    catalog.record(
      makeDescriptor({ id: "lamp", qualifiedId: "shelly:lamp", displayName: "lamp" }),
      UUID_LAMP,
    );
    await sleep(50);

    const raw = JSON.parse(await readFile(filePath, "utf-8")) as { entries: CatalogEntry[] };
    expect(raw.entries.map((entry) => entry.qualifiedId)).toEqual(["shelly:plug", "shelly:lamp"]);
  });

  it("removes an entry and reports whether it existed", async () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    catalog.record(makeDescriptor(), UUID_PLUG);

    expect(catalog.remove("shelly:plug")).toBe(true);
    expect(catalog.remove("shelly:plug")).toBe(false);
    expect(catalog.has("shelly:plug")).toBe(false);

    await catalog.flush();
    const raw = JSON.parse(await readFile(filePath, "utf-8")) as { entries: CatalogEntry[] };
    expect(raw.entries).toEqual([]);
  });
});

describe("HomekitAccessoryCatalog.prune()", () => {
  const now = Date.now();

  /** A catalog pre-populated with one entry per named source, aged in days. */
  async function seededCatalog(
    seeds: { source: string; ageDays: number; id?: string }[],
  ): Promise<HomekitAccessoryCatalog> {
    const entries = seeds.map((seed, index) =>
      makeEntry({
        source: seed.source,
        id: seed.id ?? "plug",
        qualifiedId: `${seed.source}:${seed.id ?? "plug"}`,
        displayName: seed.id ?? "plug",
        uuid: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        lastSeenAt: now - seed.ageDays * MS_PER_DAY,
      }),
    );
    await writeCatalog(filePath, entries);
    const catalog = new HomekitAccessoryCatalog(logger, filePath);
    await catalog.load();
    return catalog;
  }

  it("prunes an aged entry whose source enumerated and no longer reports it", async () => {
    const catalog = await seededCatalog([{ source: "shelly", ageDays: 40 }]);

    const pruned = catalog.prune({
      sources: [sourceStatus("shelly")],
      enumeratedIds: new Set(),
      now,
      retentionDays: 30,
    });

    expect(pruned.map((entry) => entry.qualifiedId)).toEqual(["shelly:plug"]);
    expect(catalog.has("shelly:plug")).toBe(false);

    await catalog.flush();
    const raw = JSON.parse(await readFile(filePath, "utf-8")) as { entries: CatalogEntry[] };
    expect(raw.entries).toEqual([]);
  });

  it("never prunes an entry from an unavailable source", async () => {
    const catalog = await seededCatalog([{ source: "zigbee", ageDays: 400 }]);

    const pruned = catalog.prune({
      sources: [sourceStatus("zigbee", { available: false, hasEnumerated: false })],
      enumeratedIds: new Set(),
      now,
      retentionDays: 30,
    });

    expect(pruned).toEqual([]);
    expect(catalog.has("zigbee:plug")).toBe(true);
  });

  it("never prunes an entry from a source that has not enumerated yet", async () => {
    const catalog = await seededCatalog([{ source: "zigbee", ageDays: 400 }]);

    const pruned = catalog.prune({
      sources: [sourceStatus("zigbee", { hasEnumerated: false })],
      enumeratedIds: new Set(),
      now,
      retentionDays: 30,
    });

    expect(pruned).toEqual([]);
    expect(catalog.has("zigbee:plug")).toBe(true);
  });

  it("never prunes an entry from a source this run did not start", async () => {
    const catalog = await seededCatalog([{ source: "state", ageDays: 400 }]);

    // A source that reports `available` — even `hasEnumerated` — without this run
    // having started it has no inventory to confirm an absence against, so its
    // catalog entries must survive regardless of `lastSeenAt`.
    const pruned = catalog.prune({
      sources: [sourceStatus("state", { started: false })],
      enumeratedIds: new Set(),
      now,
      retentionDays: 30,
    });

    expect(pruned).toEqual([]);
    expect(catalog.has("state:plug")).toBe(true);
  });

  it("never prunes an entry from a source this run does not register", async () => {
    const catalog = await seededCatalog([{ source: "nanoleaf", ageDays: 400 }]);

    const pruned = catalog.prune({ sources: [], enumeratedIds: new Set(), now, retentionDays: 30 });

    expect(pruned).toEqual([]);
    expect(catalog.has("nanoleaf:plug")).toBe(true);
  });

  it("keeps an absent entry inside the retention window", async () => {
    const catalog = await seededCatalog([{ source: "shelly", ageDays: 29 }]);

    const pruned = catalog.prune({
      sources: [sourceStatus("shelly")],
      enumeratedIds: new Set(),
      now,
      retentionDays: 30,
    });

    expect(pruned).toEqual([]);
    expect(catalog.has("shelly:plug")).toBe(true);
  });

  it("keeps an enumerated device regardless of its last observation", async () => {
    const catalog = await seededCatalog([{ source: "shelly", ageDays: 400 }]);

    const pruned = catalog.prune({
      sources: [sourceStatus("shelly")],
      enumeratedIds: new Set(["shelly:plug"]),
      now,
      retentionDays: 30,
    });

    expect(pruned).toEqual([]);
  });

  it("prunes nothing when retention is disabled", async () => {
    const catalog = await seededCatalog([{ source: "shelly", ageDays: 400 }]);

    const pruned = catalog.prune({
      sources: [sourceStatus("shelly")],
      enumeratedIds: new Set(),
      now,
      retentionDays: 0,
    });

    expect(pruned).toEqual([]);
    expect(catalog.has("shelly:plug")).toBe(true);
  });

  it("prunes every eligible entry and leaves the rest", async () => {
    const catalog = await seededCatalog([
      { source: "shelly", ageDays: 40 },
      { source: "zigbee", id: "0xaaa", ageDays: 40 },
      { source: "zigbee", id: "0xbbb", ageDays: 3 },
    ]);

    const pruned = catalog.prune({
      sources: [sourceStatus("shelly"), sourceStatus("zigbee")],
      enumeratedIds: new Set(),
      now,
      retentionDays: 30,
    });

    expect(pruned.map((entry) => entry.qualifiedId).sort()).toEqual([
      "shelly:plug",
      "zigbee:0xaaa",
    ]);
    expect(catalog.has("zigbee:0xbbb")).toBe(true);
    expect(catalog.entries()).toHaveLength(1);
  });
});

describe("capabilityFingerprint()", () => {
  it("is equal for equal capabilities and differs when a capability changes", () => {
    expect(capabilityFingerprint([switchCapability()])).toBe(
      capabilityFingerprint([switchCapability()]),
    );
    expect(capabilityFingerprint([switchCapability()])).not.toBe(
      capabilityFingerprint([switchCapability(), switchCapability()]),
    );
  });
});

describe("HomekitAccessoryCatalog capability validation", () => {
  const CATALOG_SOURCE = new URL("../src/services/homekit-accessory-catalog.ts", import.meta.url);

  it("Core imports rather than declares the schema", async () => {
    const source = await readFile(CATALOG_SOURCE, "utf-8");

    expect(source).toMatch(
      /import\s*\{[^}]*\bcapabilitySchema\b[^}]*\}\s*from\s*"@ts-ha\/shared\/capabilities-schema"/,
    );
    expect(source).not.toMatch(/\b(?:const|let|function)\s+capabilitySchema\b/);
  });

  it("The hand-rolled validator is gone", async () => {
    const source = await readFile(CATALOG_SOURCE, "utf-8");

    for (const removed of [
      "isPersistedCapability",
      "isOnOffValue",
      "isCapabilityValueType",
      "CAPABILITY_VALUE_TYPES",
    ]) {
      expect(source).not.toContain(removed);
    }
  });
});
