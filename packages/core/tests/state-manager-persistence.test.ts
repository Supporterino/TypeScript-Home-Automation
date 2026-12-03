import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "pino";
import pino from "pino";
import { StateManager } from "../src/state/state-manager.js";

const logger = pino({ level: "silent" });
const MODULE_SOURCE = join(import.meta.dir, "../src/state/state-manager.ts");

interface RecordingLogger {
  logger: Logger;
  debugCalls: unknown[][];
  errorCalls: unknown[][];
  infoCalls: unknown[][];
  warnCalls: unknown[][];
}

function createRecordingLogger(): RecordingLogger {
  const debugCalls: unknown[][] = [];
  const errorCalls: unknown[][] = [];
  const infoCalls: unknown[][] = [];
  const warnCalls: unknown[][] = [];
  const recording = {
    debug: (...args: unknown[]) => {
      debugCalls.push(args);
    },
    error: (...args: unknown[]) => {
      errorCalls.push(args);
    },
    info: (...args: unknown[]) => {
      infoCalls.push(args);
    },
    warn: (...args: unknown[]) => {
      warnCalls.push(args);
    },
  } as unknown as Logger;
  return { logger: recording, debugCalls, errorCalls, infoCalls, warnCalls };
}

function loggedMessage(args: unknown[]): unknown {
  return args[1];
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("timed out waiting for condition");
    }
    await sleep(5);
  }
}

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ts-ha-state-persistence-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("StateManager persistence delegation", () => {
  it("delegates persistence to the helper", async () => {
    const source = await readFile(MODULE_SOURCE, "utf-8");

    expect(source).toContain("new JsonFileStore(");
    expect(source).toContain("await this.persistence.load()");
    expect(source).toContain("await this.persistence.save()");
    expect(source).toContain("await this.persistence.flush()");
    expect(source).toContain("this.persistence.scheduleSave()");
    // The raw file primitives now live in the helper only.
    expect(source).not.toContain("readJsonWithBackup");
    expect(source).not.toContain("writeJsonAtomically");
  });

  it("keeps the public persistence API unchanged", async () => {
    const filePath = join(dir, "state.json");
    const first = new StateManager(logger, { persist: true, filePath });

    expect(typeof first.load).toBe("function");
    expect(typeof first.save).toBe("function");
    expect(typeof first.flush).toBe("function");

    first.set("night_mode", true);
    expect(await first.save()).toBeUndefined();
    expect(await first.flush()).toBeUndefined();

    const second = new StateManager(logger, { persist: true, filePath });
    expect(await second.load()).toBeUndefined();
    expect(second.get<boolean>("night_mode")).toBe(true);
  });

  it("emits unchanged operator log output", async () => {
    const recording = createRecordingLogger();
    const filePath = join(dir, "state.json");
    const state = new StateManager(recording.logger, { persist: true, filePath });

    state.set("night_mode", true);
    await state.flush();

    const persisted = recording.infoCalls.find(
      (args) => loggedMessage(args) === "State persisted to disk",
    );
    expect(persisted?.[0]).toEqual({ keys: 1, file: filePath });
  });

  it("keeps per-record serialization failures store-local", async () => {
    const recording = createRecordingLogger();
    const filePath = join(dir, "state.json");
    const state = new StateManager(recording.logger, { persist: true, filePath });
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    state.set("good_a", 1);
    state.set("bad", circular);
    state.set("good_b", "two");
    await state.flush();

    expect(JSON.parse(await readFile(filePath, "utf-8"))).toEqual({ good_a: 1, good_b: "two" });
    expect(
      recording.warnCalls.some(
        (args) => loggedMessage(args) === "Skipping unserializable state value while persisting",
      ),
    ).toBe(true);
  });

  it("logs a write failure at error and does not wedge later saves", async () => {
    const recording = createRecordingLogger();
    const obstruction = join(dir, "blocked");
    await writeFile(obstruction, "not a directory");
    const filePath = join(obstruction, "state.json");
    const state = new StateManager(recording.logger, { persist: true, filePath });

    state.set("key", "value");
    await expect(state.save()).resolves.toBeUndefined();

    const failed = recording.errorCalls.find(
      (args) => loggedMessage(args) === "Failed to persist state",
    );
    expect(failed?.[0]).toMatchObject({ file: filePath });

    await rm(obstruction);
    await state.save();
    expect(JSON.parse(await readFile(filePath, "utf-8"))).toEqual({ key: "value" });
  });

  it("declares no persistence lifecycle", async () => {
    const source = await readFile(MODULE_SOURCE, "utf-8");

    for (const member of ["flushTimer", "saveChain", "scheduleFlush", "performSave"]) {
      expect(source).not.toContain(member);
    }
  });

  it("invokes a save override from the timer", async () => {
    const filePath = join(dir, "state.json");
    const state = new StateManager(logger, { persist: true, filePath, flushIntervalMs: 20 });
    let saveCount = 0;
    const originalSave = state.save.bind(state);
    state.save = async () => {
      saveCount += 1;
      await originalSave();
    };

    state.set("scheduled", true);
    await waitFor(() => saveCount === 1);
    await sleep(50); // let the delegated write finish

    expect(saveCount).toBe(1);
    expect(JSON.parse(await readFile(filePath, "utf-8"))).toEqual({ scheduled: true });
  });

  it("writes nothing when persistence is disabled", async () => {
    const filePath = join(dir, "state.json");
    const state = new StateManager(logger, { persist: false, filePath });

    state.set("key", "value");
    await state.save();
    await state.flush();
    await state.load();

    expect(await fileExists(filePath)).toBe(false);
    expect(await fileExists(`${filePath}.bak`)).toBe(false);
    expect(await fileExists(`${filePath}.tmp`)).toBe(false);
  });
});
