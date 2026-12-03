import { afterEach, beforeEach, describe, expect, it, jest, mock } from "bun:test";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import pino from "pino";
import { CachedJsonClient } from "../src/http/cached-json-client.js";
import type { HttpClient, HttpResponse } from "../src/http/http-client.js";

const logger = pino({ level: "silent" });

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

const SECRET = "s3cr3t-appid-value";
const URL = `https://api.openweathermap.org/data/3.0/onecall?lat=49.4&lon=8.7&units=metric&appid=${SECRET}`;
const KEY = "49.4,8.7";
const TTL_MS = 5 * 60 * 1000;

interface LogRecord {
  level: "debug" | "error";
  obj: Record<string, unknown>;
  message: string;
}

interface CapturingLogger {
  logger: Logger;
  records: LogRecord[];
}

function capturingLogger(): CapturingLogger {
  const records: LogRecord[] = [];
  // Test double: expose only the log methods the client actually calls.
  const logger = {
    debug: (obj: Record<string, unknown>, message: string) => {
      records.push({ level: "debug", obj, message });
    },
    error: (obj: Record<string, unknown>, message: string) => {
      records.push({ level: "error", obj, message });
    },
  } as unknown as Logger;
  return { logger, records };
}

function httpResponse<T>(status: number, data: T): HttpResponse<T> {
  return { status, ok: status >= 200 && status < 300, headers: new Headers(), data };
}

/** Queues one response per `get` call; running out is a test bug, not a silent default. */
function createHttp(responses: HttpResponse<unknown>[]): {
  http: HttpClient;
  get: ReturnType<typeof mock>;
} {
  const get = mock(() => {
    const next = responses.shift();
    if (!next) {
      throw new Error("no mock HTTP response queued");
    }
    return Promise.resolve(next);
  });
  return { http: { get } as unknown as HttpClient, get };
}

describe("CachedJsonClient", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(1_000_000);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("lets a provider reuse the client through the same call shape", async () => {
    const { http, get } = createHttp([httpResponse(200, { current: { temperature: 12.5 } })]);
    const client = new CachedJsonClient(http, logger, "Provider");

    const data = await client.get<{ current: { temperature: number } }>(KEY, URL);

    expect(data).toEqual({ current: { temperature: 12.5 } });
    expect(get).toHaveBeenCalledWith(URL);
  });

  describe("TTL cache", () => {
    it("serves a fresh entry without a request", async () => {
      const { http, get } = createHttp([httpResponse(200, { value: 1 })]);
      const client = new CachedJsonClient(http, logger, "Provider");

      const first = await client.get<{ value: number }>(KEY, URL);
      const second = await client.get<{ value: number }>(KEY, URL);

      expect(first).toEqual({ value: 1 });
      expect(second).toEqual({ value: 1 });
      expect(get).toHaveBeenCalledTimes(1);
    });

    it("refetches an expired entry after the default five-minute TTL", async () => {
      const { http, get } = createHttp([
        httpResponse(200, { value: 1 }),
        httpResponse(200, { value: 2 }),
      ]);
      const client = new CachedJsonClient(http, logger, "Provider");

      await client.get(KEY, URL);
      // One millisecond past the TTL keeps the boundary unambiguous.
      jest.setSystemTime(1_000_000 + TTL_MS + 1);
      const refreshed = await client.get<{ value: number }>(KEY, URL);
      // Still inside the new entry's TTL: a stored refetch must not request again.
      const cached = await client.get<{ value: number }>(KEY, URL);

      expect(refreshed).toEqual({ value: 2 });
      expect(cached).toEqual({ value: 2 });
      expect(get).toHaveBeenCalledTimes(2);
    });

    it("isolates distinct keys even for the same URL", async () => {
      const { http, get } = createHttp([
        httpResponse(200, { value: "first" }),
        httpResponse(200, { value: "second" }),
      ]);
      const client = new CachedJsonClient(http, logger, "Provider");

      const first = await client.get<{ value: string }>(KEY, URL);
      const second = await client.get<{ value: string }>(`${KEY},1`, URL);

      expect(first).toEqual({ value: "first" });
      expect(second).toEqual({ value: "second" });
      expect(get).toHaveBeenCalledTimes(2);
    });

    it("bounds the cache to maxEntries by evicting the oldest key", async () => {
      const { http, get } = createHttp([
        httpResponse(200, { value: "a" }),
        httpResponse(200, { value: "b" }),
        httpResponse(200, { value: "c" }),
        httpResponse(200, { value: "a-refetched" }),
      ]);
      const client = new CachedJsonClient(http, logger, "Provider", TTL_MS, 2);

      await client.get("a", URL);
      await client.get("b", URL);
      // Fills the bound; "a" is the oldest and gets evicted.
      await client.get("c", URL);
      const refetched = await client.get<{ value: string }>("a", URL);

      expect(refetched).toEqual({ value: "a-refetched" });
      expect(get).toHaveBeenCalledTimes(4);
    });

    it("does not cache a non-OK response", async () => {
      const { http, get } = createHttp([
        httpResponse(401, { error: "unauthorized" }),
        httpResponse(200, { value: 1 }),
      ]);
      const client = new CachedJsonClient(http, logger, "OpenWeatherMap");

      await expect(client.get(KEY, URL)).rejects.toThrow("OpenWeatherMap API error: HTTP 401");
      const data = await client.get<{ value: number }>(KEY, URL);

      expect(data).toEqual({ value: 1 });
      expect(get).toHaveBeenCalledTimes(2);
    });
  });

  describe("error handling", () => {
    it("throws a provider-labelled error on a non-OK response", async () => {
      const { http } = createHttp([httpResponse(500, {})]);
      const client = new CachedJsonClient(http, logger, "Open-Meteo");

      await expect(client.get(KEY, URL)).rejects.toThrow("Open-Meteo API error: HTTP 500");
    });

    it("names the provider for an authorization failure", async () => {
      const { http } = createHttp([httpResponse(401, {})]);
      const client = new CachedJsonClient(http, logger, "OpenWeatherMap");

      await expect(client.get(KEY, URL)).rejects.toThrow("OpenWeatherMap API error: HTTP 401");
    });
  });

  describe("logging", () => {
    it("never logs the request URL, appid value, or cache key on hit, miss, and failure", async () => {
      const { http, get } = createHttp([httpResponse(200, { value: 1 }), httpResponse(500, {})]);
      const { logger: recording, records } = capturingLogger();
      const client = new CachedJsonClient(http, recording, "OpenWeatherMap");

      // Miss, hit, then a failure on a distinct key.
      await client.get(KEY, URL, { latitude: 49.4, longitude: 8.7 });
      await client.get(KEY, URL, { latitude: 49.4, longitude: 8.7 });
      await expect(client.get(`${KEY},1`, URL, { latitude: 49.4, longitude: 8.7 })).rejects.toThrow(
        "OpenWeatherMap API error: HTTP 500",
      );

      const serialized = JSON.stringify(records);
      expect(serialized).not.toContain(URL);
      expect(serialized).not.toContain(SECRET);
      expect(serialized).not.toContain(KEY);
      expect(serialized).not.toContain("data/3.0/onecall");
      expect(serialized).not.toContain("appid");
      expect(serialized).toContain("OpenWeatherMap");
      expect(serialized).toContain("49.4");
      expect(serialized).toContain("8.7");
      expect(get).toHaveBeenCalledTimes(2);

      const failures = records.filter((record) => record.level === "error");
      expect(failures).toHaveLength(1);
      expect(failures[0]?.obj).toEqual({ provider: "OpenWeatherMap", status: 500 });
    });

    it("logs hits and misses with the provider label and coordinates only", async () => {
      const { http } = createHttp([httpResponse(200, { value: 1 })]);
      const { logger: recording, records } = capturingLogger();
      const client = new CachedJsonClient(http, recording, "Open-Meteo");

      await client.get(KEY, URL, { latitude: 49.4, longitude: 8.7 });
      await client.get(KEY, URL, { latitude: 49.4, longitude: 8.7 });

      expect(records).toHaveLength(2);
      for (const record of records) {
        expect(record.level).toBe("debug");
        expect(record.obj).toEqual({
          latitude: 49.4,
          longitude: 8.7,
          provider: "Open-Meteo",
        });
        expect(record.obj).not.toHaveProperty("url");
      }
    });

    it("keeps only latitude and longitude when a caller supplies wider fields", async () => {
      const { http } = createHttp([httpResponse(200, { value: 1 })]);
      const { logger: recording, records } = capturingLogger();
      const client = new CachedJsonClient(http, recording, "OpenWeatherMap");
      // A wider object still assigns: TypeScript allows extra properties outside a fresh literal.
      const wider = { latitude: 49.4, longitude: 8.7, url: URL, appid: SECRET };

      await client.get(KEY, URL, wider);

      expect(records).toHaveLength(1);
      expect(records[0]?.obj).toEqual({
        provider: "OpenWeatherMap",
        latitude: 49.4,
        longitude: 8.7,
      });
      const serialized = JSON.stringify(records);
      expect(serialized).not.toContain(URL);
      expect(serialized).not.toContain(SECRET);
    });
  });

  it("keeps CachedJsonClient absent from the public surface", async () => {
    const core = await import("../src/index.js");
    expect("CachedJsonClient" in core).toBe(false);

    const inventory = await readFile(
      join(import.meta.dir, "../../../scripts/contract-inventory.json"),
      "utf-8",
    );
    expect(inventory.includes("CachedJsonClient")).toBe(false);
  });

  it("scopes the cached JSON client changeset to @ts-ha/core", async () => {
    const changesetPath = join(import.meta.dir, "../../../.changeset/brisk-herons-cache-client.md");
    // `changeset version` deletes the file after folding its summary into the changelog.
    if (!(await fileExists(changesetPath))) {
      return;
    }
    const contents = await readFile(changesetPath, "utf-8");
    const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(contents);
    expect(frontMatter?.[1]?.trim()).toBe('"@ts-ha/core": patch');
  });
});
