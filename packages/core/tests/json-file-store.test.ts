import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino, { type Logger } from "pino";
import { JsonFileStore, type JsonFileStoreOptions } from "../src/state/json-persistence.js";

const logger = pino({ level: "silent" });

interface RecordingLogger {
  logger: Logger;
  debugCalls: unknown[][];
  errorCalls: unknown[][];
  warnCalls: unknown[][];
}

function createRecordingLogger(): RecordingLogger {
  const debugCalls: unknown[][] = [];
  const errorCalls: unknown[][] = [];
  const warnCalls: unknown[][] = [];
  // Test double: expose only the log methods the store actually calls.
  const logger = {
    debug: (...args: unknown[]) => debugCalls.push(args),
    error: (...args: unknown[]) => errorCalls.push(args),
    warn: (...args: unknown[]) => warnCalls.push(args),
  } as unknown as Logger;
  return { logger, debugCalls, errorCalls, warnCalls };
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

function makeStore(overrides: Partial<JsonFileStoreOptions> = {}): JsonFileStore {
  return new JsonFileStore({
    logger,
    filePath: join(dir, "store.json"),
    label: "state",
    serialize: () => ({ contents: "{}", count: 0 }),
    restore: () => undefined,
    onPersisted: () => undefined,
    onPersistFailed: () => undefined,
    ...overrides,
  });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ts-ha-json-store-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("JsonFileStore", () => {
  it("rotates the backup and leaves no temp file on a successful write", async () => {
    const filePath = join(dir, "store.json");
    let contents = JSON.stringify({ value: 1 });
    const store = makeStore({ filePath, serialize: () => ({ contents, count: 1 }) });

    await store.save();
    contents = JSON.stringify({ value: 2 });
    await store.save();

    expect(JSON.parse(await readFile(filePath, "utf-8"))).toEqual({ value: 2 });
    expect(JSON.parse(await readFile(`${filePath}.bak`, "utf-8"))).toEqual({ value: 1 });
    expect(await fileExists(`${filePath}.tmp`)).toBe(false);
  });

  it("logs a failed write through the callback and does not wedge persistence", async () => {
    const obstruction = join(dir, "blocked");
    await writeFile(obstruction, "not a directory");
    const filePath = join(obstruction, "store.json");
    const failures: unknown[] = [];
    const store = makeStore({
      filePath,
      serialize: () => ({ contents: JSON.stringify({ ok: true }), count: 1 }),
      onPersistFailed: (err) => failures.push(err),
    });

    await store.save();
    expect(failures).toHaveLength(1);

    await rm(obstruction);
    await store.save();
    expect(failures).toHaveLength(1);
    expect(JSON.parse(await readFile(filePath, "utf-8"))).toEqual({ ok: true });
  });

  it("keeps saving after the failure callback throws", async () => {
    const obstruction = join(dir, "blocked");
    await writeFile(obstruction, "not a directory");
    const filePath = join(obstruction, "store.json");
    const store = makeStore({
      filePath,
      serialize: () => ({ contents: JSON.stringify({ ok: true }), count: 1 }),
      onPersistFailed: () => {
        throw new Error("failure callback exploded");
      },
    });

    await expect(store.save()).resolves.toBeUndefined();

    await rm(obstruction);
    await store.save();
    expect(JSON.parse(await readFile(filePath, "utf-8"))).toEqual({ ok: true });
  });

  it("keeps saving when the failure callback and the logger both throw", async () => {
    const obstruction = join(dir, "blocked");
    await writeFile(obstruction, "not a directory");
    const filePath = join(obstruction, "store.json");
    const store = makeStore({
      filePath,
      logger: {
        debug: () => undefined,
        warn: () => undefined,
        error: () => {
          throw new Error("logger exploded");
        },
      } as unknown as Logger,
      serialize: () => ({ contents: JSON.stringify({ ok: true }), count: 1 }),
      onPersistFailed: () => {
        throw new Error("failure callback exploded");
      },
    });

    await expect(store.save()).resolves.toBeUndefined();

    await rm(obstruction);
    await store.save();
    expect(JSON.parse(await readFile(filePath, "utf-8"))).toEqual({ ok: true });
  });

  it("recovers from the backup when the primary is corrupt", async () => {
    const filePath = join(dir, "store.json");
    const recording = createRecordingLogger();
    const restored: Array<{ parsed: Record<string, unknown>; file: string }> = [];
    const store = makeStore({
      filePath,
      logger: recording.logger,
      restore: (parsed, file) => restored.push({ parsed, file }),
    });

    await writeFile(filePath, "{not json");
    await writeFile(`${filePath}.bak`, JSON.stringify({ recovered: true }));

    await store.load();

    expect(restored).toEqual([{ parsed: { recovered: true }, file: `${filePath}.bak` }]);
    expect(recording.errorCalls[0]?.[1]).toBe(
      "Persisted state file is corrupt, attempting backup recovery",
    );
    expect(recording.errorCalls[0]?.[0]).toMatchObject({ file: filePath });
  });

  it("starts empty and logs at debug when the primary is missing", async () => {
    const filePath = join(dir, "store.json");
    const recording = createRecordingLogger();
    const restored: unknown[] = [];
    const store = makeStore({
      filePath,
      logger: recording.logger,
      restore: (parsed) => restored.push(parsed),
    });

    await expect(store.load()).resolves.toBeUndefined();

    expect(restored).toHaveLength(0);
    expect(recording.debugCalls).toHaveLength(1);
    expect(recording.debugCalls[0]?.[1]).toBe("No persisted state file found, starting fresh");
    expect(recording.debugCalls[0]?.[0]).toMatchObject({ file: filePath });
  });

  it("starts empty when both the primary and the backup are corrupt", async () => {
    const filePath = join(dir, "store.json");
    const recording = createRecordingLogger();
    const restored: unknown[] = [];
    const store = makeStore({
      filePath,
      logger: recording.logger,
      restore: (parsed) => restored.push(parsed),
    });

    await writeFile(filePath, "{not json");
    await writeFile(`${filePath}.bak`, "{also not json");

    await expect(store.load()).resolves.toBeUndefined();

    expect(restored).toHaveLength(0);
    expect(recording.errorCalls).toHaveLength(2);
    expect(recording.errorCalls[1]?.[1]).toBe(
      "Backup state file missing or corrupt, starting with an empty store",
    );
    expect(recording.errorCalls[1]?.[0]).toMatchObject({ file: `${filePath}.bak` });
  });

  it("treats a restore validation failure as corruption and applies the backup", async () => {
    const filePath = join(dir, "store.json");
    const recording = createRecordingLogger();
    const restored: Array<Record<string, unknown>> = [];
    const store = makeStore({
      filePath,
      logger: recording.logger,
      restore: (parsed) => {
        if (parsed.marker === "bad") {
          throw new Error("invalid shape");
        }
        restored.push(parsed);
      },
    });

    await writeFile(filePath, JSON.stringify({ marker: "bad" }));
    await writeFile(`${filePath}.bak`, JSON.stringify({ marker: "good" }));

    await store.load();

    expect(restored).toEqual([{ marker: "good" }]);
    expect(recording.errorCalls.length).toBeGreaterThan(0);
  });

  it("produces one write from a burst of mutations inside one flush interval", async () => {
    const filePath = join(dir, "store.json");
    let writes = 0;
    let persistedCount = 0;
    let value = 0;
    const store = makeStore({
      filePath,
      flushIntervalMs: 25,
      serialize: () => {
        writes += 1;
        return { contents: JSON.stringify({ value }), count: 1 };
      },
      onPersisted: () => {
        persistedCount += 1;
      },
    });

    for (let i = 0; i < 20; i += 1) {
      value = i;
      store.scheduleSave();
    }

    await waitFor(() => persistedCount === 1);
    await sleep(80);
    expect(writes).toBe(1);
    expect(persistedCount).toBe(1);
    expect(JSON.parse(await readFile(filePath, "utf-8"))).toEqual({ value: 19 });
  });

  it("writes on every mutation when the flush interval is zero", async () => {
    const filePath = join(dir, "store.json");
    let writes = 0;
    let persisted = 0;
    const store = makeStore({
      filePath,
      flushIntervalMs: 0,
      serialize: () => {
        writes += 1;
        return { contents: JSON.stringify({ n: writes }), count: writes };
      },
      onPersisted: () => {
        persisted += 1;
      },
    });

    store.scheduleSave();
    store.scheduleSave();
    store.scheduleSave();

    // Wait for every write to reach disk, not just for serialization to start: a
    // fire-and-forget save serializes before its rename, so `writes` alone races.
    await waitFor(() => persisted === 3);
    expect(writes).toBe(3);
    expect(JSON.parse(await readFile(filePath, "utf-8"))).toEqual({ n: 3 });
  });

  it("writes immediately and cancels the timer on flush", async () => {
    const filePath = join(dir, "store.json");
    let writes = 0;
    const store = makeStore({
      filePath,
      flushIntervalMs: 100,
      serialize: () => {
        writes += 1;
        return { contents: JSON.stringify({ n: writes }), count: writes };
      },
    });

    store.scheduleSave();
    await store.flush();

    expect(writes).toBe(1);
    await sleep(200);
    expect(writes).toBe(1);
  });

  it("invokes a store save override from the timer", async () => {
    const filePath = join(dir, "store.json");
    class OverridingStore extends JsonFileStore {
      saveCalls = 0;
      savesCompleted = 0;

      override async save(): Promise<void> {
        this.saveCalls += 1;
        await super.save();
        this.savesCompleted += 1;
      }
    }
    const store = new OverridingStore({
      logger,
      filePath,
      label: "state",
      flushIntervalMs: 20,
      serialize: () => ({ contents: JSON.stringify({ saved: true }), count: 1 }),
      restore: () => undefined,
      onPersisted: () => undefined,
      onPersistFailed: () => undefined,
    });

    store.scheduleSave();
    await waitFor(() => store.savesCompleted === 1);

    expect(store.saveCalls).toBe(1);
    expect(JSON.parse(await readFile(filePath, "utf-8"))).toEqual({ saved: true });
  });

  it("does not overlap concurrent saves and leaves a valid file", async () => {
    const filePath = join(dir, "store.json");
    const snapshot = { ok: true };
    let inFlight = 0;
    let maxInFlight = 0;
    let persistedCount = 0;
    const failures: unknown[] = [];
    const store = makeStore({
      filePath,
      serialize: () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return { contents: JSON.stringify(snapshot), count: 1 };
      },
      onPersisted: (count) => {
        inFlight -= 1;
        persistedCount += count;
      },
      onPersistFailed: (err) => {
        inFlight -= 1;
        failures.push(err);
      },
    });

    const calls = Array.from({ length: 5 }, () => store.save());
    await Promise.all(calls);

    expect(maxInFlight).toBe(1);
    expect(inFlight).toBe(0);
    expect(persistedCount).toBe(5);
    expect(failures).toHaveLength(0);
    expect(JSON.parse(await readFile(filePath, "utf-8"))).toEqual(snapshot);
    expect(await fileExists(`${filePath}.tmp`)).toBe(false);
  });

  it("writes nothing when persistence is disabled", async () => {
    const filePath = join(dir, "store.json");
    let serialized = 0;
    let restored = 0;
    const store = makeStore({
      filePath,
      persist: false,
      serialize: () => {
        serialized += 1;
        return { contents: "{}", count: 0 };
      },
      restore: () => {
        restored += 1;
      },
    });

    await store.load();
    store.scheduleSave();
    await store.save();
    await store.flush();
    await sleep(30);

    expect(serialized).toBe(0);
    expect(restored).toBe(0);
    expect(await fileExists(filePath)).toBe(false);
    expect(await fileExists(`${filePath}.tmp`)).toBe(false);
    expect(await fileExists(`${filePath}.bak`)).toBe(false);
  });

  it("is absent from the core barrel and the shared contract inventory", async () => {
    const core = await import("../src/index.js");
    expect("JsonFileStore" in core).toBe(false);

    const inventory = await readFile(
      join(import.meta.dir, "../../../scripts/contract-inventory.json"),
      "utf-8",
    );
    expect(inventory.includes("JsonFileStore")).toBe(false);
  });

  it("scopes the JSON persistence consolidation changeset to @ts-ha/core", async () => {
    const changesetPath = join(import.meta.dir, "../../../.changeset/calm-pandas-consolidate.md");
    // `changeset version` deletes the file after folding its summary into the changelog.
    if (!(await fileExists(changesetPath))) {
      return;
    }
    const contents = await readFile(changesetPath, "utf-8");
    const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(contents);
    expect(frontMatter?.[1]?.trim()).toBe('"@ts-ha/core": patch');
  });
});
