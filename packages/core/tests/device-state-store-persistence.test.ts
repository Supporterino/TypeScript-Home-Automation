import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { readFile, unlink, writeFile } from "node:fs/promises";
import type { DeviceObservation } from "@ts-ha/shared";
import type { Logger } from "pino";
import pino from "pino";
import { DeviceStateStore } from "../src/device-sources/device-state-store.js";
import { JsonFileStore } from "../src/state/json-persistence.js";

const logger = pino({ level: "silent" });
const TEST_FILE = "./test-device-state-persistence-helper.json";
const BAD_ID = "zigbee:0xbad";
const GOOD_ID = "zigbee:0xgood";

const RECORDED_AT = 1_700_000_000_000;
const OBSERVATION: DeviceObservation = { mode: "push", observedAt: RECORDED_AT };

interface LogCall {
  level: "debug" | "info" | "warn" | "error";
  obj: Record<string, unknown>;
  msg: string;
}

/** A logger that records calls instead of writing them, so log lines can be asserted. */
function createRecordingLogger(): { logger: Logger; calls: LogCall[] } {
  const calls: LogCall[] = [];
  const record =
    (level: LogCall["level"]) =>
    (obj: unknown, msg: string): void => {
      calls.push({ level, obj: (obj ?? {}) as Record<string, unknown>, msg });
    };
  const logger = {
    debug: record("debug"),
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
  } as unknown as Logger;
  return { logger, calls };
}

async function removeTestFiles(): Promise<void> {
  for (const path of [TEST_FILE, `${TEST_FILE}.bak`, `${TEST_FILE}.tmp`]) {
    try {
      await unlink(path);
    } catch {
      // ignore if file doesn't exist
    }
  }
}

describe("DeviceStateStore persistence helper", () => {
  afterEach(removeTestFiles);

  it("delegates persistence to the helper for load, save, flush, and scheduled saves", async () => {
    const loadSpy = spyOn(JsonFileStore.prototype, "load").mockResolvedValue();
    const saveSpy = spyOn(JsonFileStore.prototype, "save").mockResolvedValue();
    const flushSpy = spyOn(JsonFileStore.prototype, "flush").mockResolvedValue();
    const scheduleSaveSpy = spyOn(JsonFileStore.prototype, "scheduleSave").mockImplementation(
      () => {},
    );

    try {
      const store = new DeviceStateStore(logger, { persist: false });

      await store.load();
      await store.save();
      await store.flush();
      store.record(GOOD_ID, { state: "ON" }, OBSERVATION);
      store.prune(GOOD_ID);

      expect(loadSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(flushSpy).toHaveBeenCalledTimes(1);
      expect(scheduleSaveSpy).toHaveBeenCalledTimes(2);
    } finally {
      loadSpy.mockRestore();
      saveSpy.mockRestore();
      flushSpy.mockRestore();
      scheduleSaveSpy.mockRestore();
    }
  });

  it("keeps the public persistence API unchanged", async () => {
    const store = new DeviceStateStore(logger, { persist: true, filePath: TEST_FILE });

    expect(typeof store.load).toBe("function");
    expect(typeof store.save).toBe("function");
    expect(typeof store.flush).toBe("function");

    store.record(GOOD_ID, { state: "ON" }, OBSERVATION);
    expect(await store.save()).toBeUndefined();
    expect(await store.flush()).toBeUndefined();
    expect(await store.load()).toBeUndefined();
  });

  it("declares no persistence lifecycle, flushTimer, saveChain, scheduleFlush, or performSave", async () => {
    const source = await readFile(
      new URL("../src/device-sources/device-state-store.ts", import.meta.url),
      "utf-8",
    );

    expect(source).toContain("new JsonFileStore(");
    for (const legacy of ["flushTimer", "saveChain", "scheduleFlush", "performSave"]) {
      expect(source).not.toContain(legacy);
    }
  });

  it("skips an unserializable record and logs it while persisting the remaining records", async () => {
    const recording = createRecordingLogger();
    const store = new DeviceStateStore(recording.logger, {
      persist: true,
      filePath: TEST_FILE,
    });

    // BigInt cannot be serialized by JSON.stringify; the record must be skipped.
    store.record(BAD_ID, { value: 1n }, OBSERVATION);
    store.record(GOOD_ID, { state: "ON" }, OBSERVATION);
    await store.flush();

    const onDisk = JSON.parse(await readFile(TEST_FILE, "utf-8"));
    expect(onDisk[GOOD_ID]).toEqual({ state: { state: "ON" }, observation: OBSERVATION });
    expect(onDisk[BAD_ID]).toBeUndefined();

    const warning = recording.calls.find(
      (call) => call.msg === "Skipping unserializable device state while persisting",
    );
    expect(warning?.level).toBe("warn");
    expect(warning?.obj.qualifiedId).toBe(BAD_ID);
    expect(warning?.obj.err).toBeInstanceOf(Error);
  });

  it("logs 'Device state persisted to disk' at info with devices and file", async () => {
    const recording = createRecordingLogger();
    const store = new DeviceStateStore(recording.logger, {
      persist: true,
      filePath: TEST_FILE,
    });
    store.record(GOOD_ID, { state: "ON" }, OBSERVATION);
    await store.flush();

    const persisted = recording.calls.find((call) => call.msg === "Device state persisted to disk");
    expect(persisted?.level).toBe("info");
    expect(persisted?.obj).toEqual({ devices: 1, file: TEST_FILE });
  });

  it("logs a malformed record warning while loading and reports the restored count", async () => {
    await writeFile(
      TEST_FILE,
      JSON.stringify({
        "zigbee:0xmalformed": { state: "ON" },
        [GOOD_ID]: { state: { state: "ON" }, observation: OBSERVATION },
      }),
      "utf-8",
    );
    const recording = createRecordingLogger();
    const store = new DeviceStateStore(recording.logger, {
      persist: true,
      filePath: TEST_FILE,
    });

    await store.load();

    expect(store.get(GOOD_ID)?.state).toEqual({ state: "ON" });
    const warning = recording.calls.find(
      (call) => call.msg === "Skipping malformed device state record while loading",
    );
    expect(warning?.level).toBe("warn");
    expect(warning?.obj).toEqual({ qualifiedId: "zigbee:0xmalformed" });

    const restored = recording.calls.find((call) => call.msg === "Device state restored from disk");
    expect(restored?.level).toBe("info");
    expect(restored?.obj).toEqual({ devices: 1, file: TEST_FILE });
  });
});
