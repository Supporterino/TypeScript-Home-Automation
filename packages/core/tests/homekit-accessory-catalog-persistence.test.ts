/**
 * The catalog's persistence delegation: every load, save and flush goes through the
 * shared `JsonFileStore`, the module keeps no lifecycle of its own, and its operator
 * log lines stay at the documented level and fields.
 */
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@ts-ha/shared";
import type { Logger } from "pino";
import pino from "pino";
import type { DeviceDescriptor } from "../src/device-sources/device-source.js";
import {
  ACCESSORY_CATALOG_FILE_NAME,
  HomekitAccessoryCatalog,
} from "../src/services/homekit-accessory-catalog.js";
import { JsonFileStore } from "../src/state/json-persistence.js";

const logger = pino({ level: "silent" });
const UUID_PLUG = "00000000-0000-4000-8000-00000000a001";

let dir: string;
let filePath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ts-ha-accessory-catalog-persistence-"));
  filePath = join(dir, ACCESSORY_CATALOG_FILE_NAME);
});

afterEach(async () => {
  mock.restore();
  await rm(dir, { recursive: true, force: true });
});

function switchCapability(): Capability {
  return {
    kind: "switch",
    property: "on",
    access: { readable: true, writable: true },
    valueType: "boolean",
  };
}

function makeDescriptor(): DeviceDescriptor {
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
  };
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

/** Resolve after `ms`. */
function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

describe("HomekitAccessoryCatalog persistence delegation", () => {
  it("delegates load, save, and flush to the JsonFileStore helper", async () => {
    const load = spyOn(JsonFileStore.prototype, "load").mockImplementation(async () => {});
    const scheduleSave = spyOn(JsonFileStore.prototype, "scheduleSave").mockImplementation(
      () => {},
    );
    const flush = spyOn(JsonFileStore.prototype, "flush").mockImplementation(async () => {});
    const catalog = new HomekitAccessoryCatalog(logger, filePath);

    await catalog.load();
    catalog.save();
    await catalog.flush();

    expect(load).toHaveBeenCalledTimes(1);
    expect(scheduleSave).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("declares no store-local persistence lifecycle", async () => {
    const source = await readFile(
      new URL("../src/services/homekit-accessory-catalog.ts", import.meta.url),
      "utf-8",
    );

    expect(source).toContain("new JsonFileStore(");
    for (const banned of [
      "flushTimer",
      "saveChain",
      "scheduleFlush",
      "performSave",
      "performWrite",
      "write(",
    ]) {
      expect(source).not.toContain(banned);
    }
  });

  it("keeps the public persistence API unchanged", async () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath);

    expect(typeof catalog.load).toBe("function");
    expect(typeof catalog.save).toBe("function");
    expect(typeof catalog.flush).toBe("function");

    expect(catalog.save()).toBeUndefined();
    expect(await catalog.flush()).toBeUndefined();
    expect(await catalog.load()).toBeUndefined();
  });

  it("uses the helper's serialized save from the timer even when save() is replaced", async () => {
    const debounceMs = 20;
    const catalog = new HomekitAccessoryCatalog(logger, filePath, { debounceMs });
    catalog.record(makeDescriptor(), UUID_PLUG);

    // Replace the public scheduling entry point before the coalesced timer fires.
    // The timer must run the helper's serialized save directly, not re-enter save().
    let replacedCalls = 0;
    catalog.save = () => {
      replacedCalls += 1;
    };

    await sleep(debounceMs * 5);

    expect(replacedCalls).toBe(0);
    const raw = JSON.parse(await readFile(filePath, "utf-8")) as { entries: unknown[] };
    expect(raw.entries).toHaveLength(1);
  });

  it("keeps save() synchronous and lets the helper timer write", async () => {
    const catalog = new HomekitAccessoryCatalog(logger, filePath, { debounceMs: 5 });
    catalog.record(makeDescriptor(), UUID_PLUG);

    expect(catalog.save()).toBeUndefined();
    // The debounce is still pending: save() only schedules through the helper.
    await expect(readFile(filePath, "utf-8")).rejects.toThrow();

    await sleep(100);
    const raw = JSON.parse(await readFile(filePath, "utf-8")) as { entries: unknown[] };
    expect(raw.entries).toHaveLength(1);
  });

  it("coalesces a synchronous burst on the next tick when debounceMs is 0", async () => {
    const save = spyOn(JsonFileStore.prototype, "save").mockImplementation(async () => {});
    const catalog = new HomekitAccessoryCatalog(logger, filePath, { debounceMs: 0 });

    catalog.record(makeDescriptor(), UUID_PLUG);
    catalog.record(
      { ...makeDescriptor(), id: "lamp", qualifiedId: "shelly:lamp", displayName: "lamp" },
      "00000000-0000-4000-8000-00000000a002",
    );

    // Still deferred: the burst must not write once per record.
    expect(save).not.toHaveBeenCalled();

    await sleep(50);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("always persists, with no persistence opt-out", async () => {
    const capturing = makeCapturingLogger();
    const catalog = new HomekitAccessoryCatalog(capturing.logger, filePath, { debounceMs: 0 });

    catalog.record(makeDescriptor(), UUID_PLUG);
    await sleep(100);

    const raw = JSON.parse(await readFile(filePath, "utf-8")) as { entries: unknown[] };
    expect(raw.entries).toHaveLength(1);
    expect(
      capturing.records.some((record) => record.msg === "HomeKit accessory catalog persisted"),
    ).toBe(true);
  });

  it("logs the persisted message at debug with entries and file", async () => {
    const capturing = makeCapturingLogger();
    const catalog = new HomekitAccessoryCatalog(capturing.logger, filePath);
    catalog.record(makeDescriptor(), UUID_PLUG);

    await catalog.flush();

    const record = capturing.records.find(
      (candidate) => candidate.msg === "HomeKit accessory catalog persisted",
    );
    expect(record?.level).toBe(20);
    expect(record?.entries).toBe(1);
    expect(record?.file).toBe(filePath);
  });

  it("logs the failure message when a write fails", async () => {
    const capturing = makeCapturingLogger();
    // A directory where the catalog file should be makes the atomic write fail.
    await mkdir(filePath, { recursive: true });
    const catalog = new HomekitAccessoryCatalog(capturing.logger, filePath);
    catalog.record(makeDescriptor(), UUID_PLUG);

    await catalog.flush();

    const record = capturing.records.find(
      (candidate) => candidate.msg === "Failed to persist the accessory catalog",
    );
    expect(record?.level).toBe(50);
    expect(record?.file).toBe(filePath);
  });
});
