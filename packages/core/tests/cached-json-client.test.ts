import { afterEach, describe, expect, it, jest, mock } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "pino";
import { CachedJsonClient } from "../src/http/cached-json-client.js";
import type { HttpClient, HttpResponse } from "../src/http/http-client.js";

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
  afterEach(() => {
    jest.useRealTimers();
  });

  describe("TTL cache", () => {
    it("serves a fresh entry without a request", async () => {
      jest.useFakeTimers();
      jest.setSystemTime(1_000_000);
      const { http, get } = createHttp([httpResponse(200, { value: 1 })]);
      const { logger } = capturingLogger();
      const client = new CachedJsonClient(http, logger, "Provider");

      const first = await client.get<{ value: number }>("key", "https://example.test/data");
      const second = await client.get<{ value: number }>("key", "https://example.test/data");

      expect(first).toEqual({ value: 1 });
      expect(second).toEqual({ value: 1 });
      expect(get).toHaveBeenCalledTimes(1);
    });

    it("refetches an expired entry after the default five-minute TTL", async () => {
      jest.useFakeTimers();
      jest.setSystemTime(1_000_000);
      const { http, get } = createHttp([
        httpResponse(200, { value: 1 }),
        httpResponse(200, { value: 2 }),
      ]);
      const { logger } = capturingLogger();
      const client = new CachedJsonClient(http, logger, "Provider");

      await client.get("key", "https://example.test/data");
      jest.advanceTimersByTime(5 * 60 * 1000);
      const refreshed = await client.get<{ value: number }>("key", "https://example.test/data");

      expect(refreshed).toEqual({ value: 2 });
      expect(get).toHaveBeenCalledTimes(2);
    });

    it("isolates distinct keys even for the same URL", async () => {
      jest.useFakeTimers();
      jest.setSystemTime(1_000_000);
      const { http, get } = createHttp([
        httpResponse(200, { value: "first" }),
        httpResponse(200, { value: "second" }),
      ]);
      const { logger } = capturingLogger();
      const client = new CachedJsonClient(http, logger, "Provider");

      const first = await client.get<{ value: string }>("key-a", "https://example.test/data");
      const second = await client.get<{ value: string }>("key-b", "https://example.test/data");

      expect(first).toEqual({ value: "first" });
      expect(second).toEqual({ value: "second" });
      expect(get).toHaveBeenCalledTimes(2);
    });

    it("does not cache a non-OK response", async () => {
      jest.useFakeTimers();
      jest.setSystemTime(1_000_000);
      const { http, get } = createHttp([
        httpResponse(500, { error: "boom" }),
        httpResponse(200, { value: 1 }),
      ]);
      const { logger } = capturingLogger();
      const client = new CachedJsonClient(http, logger, "Provider");

      await expect(client.get("key", "https://example.test/data")).rejects.toThrow(
        "Provider API error: HTTP 500",
      );
      const data = await client.get<{ value: number }>("key", "https://example.test/data");

      expect(data).toEqual({ value: 1 });
      expect(get).toHaveBeenCalledTimes(2);
    });
  });

  describe("error handling", () => {
    it("throws a provider-labelled error on a non-OK response", async () => {
      const { http } = createHttp([httpResponse(500, {})]);
      const { logger } = capturingLogger();
      const client = new CachedJsonClient(http, logger, "Open-Meteo");

      await expect(client.get("key", "https://example.test/data")).rejects.toThrow(
        "Open-Meteo API error: HTTP 500",
      );
    });

    it("names the provider for an authorization failure", async () => {
      const { http } = createHttp([httpResponse(401, {})]);
      const { logger } = capturingLogger();
      const client = new CachedJsonClient(http, logger, "OpenWeatherMap");

      await expect(client.get("key", "https://example.test/data")).rejects.toThrow(
        "OpenWeatherMap API error: HTTP 401",
      );
    });

    it("logs the failure with the provider label and status only", async () => {
      const { http } = createHttp([httpResponse(500, {})]);
      const { logger, records } = capturingLogger();
      const client = new CachedJsonClient(http, logger, "Provider");

      await expect(client.get("key", "https://example.test/data")).rejects.toThrow(
        "Provider API error: HTTP 500",
      );

      const errors = records.filter((record) => record.level === "error");
      expect(errors).toHaveLength(1);
      expect(errors[0]?.obj).toEqual({ provider: "Provider", status: 500 });
    });
  });

  describe("logging", () => {
    it("never logs the request URL, appid value, or cache key", async () => {
      jest.useFakeTimers();
      jest.setSystemTime(1_000_000);
      const secret = "SUPER_SECRET_APPID";
      const key = "52.52,13.4";
      const url = `https://example.test/data?appid=${secret}`;
      const { http } = createHttp([httpResponse(200, { value: 1 }), httpResponse(500, {})]);
      const { logger, records } = capturingLogger();
      const client = new CachedJsonClient(http, logger, "OpenWeatherMap");

      await client.get(key, url, { latitude: 52.52, longitude: 13.4 });
      await client.get(key, url, { latitude: 52.52, longitude: 13.4 });
      await expect(
        client.get("other-key", url, { latitude: 52.52, longitude: 13.4 }),
      ).rejects.toThrow("OpenWeatherMap API error: HTTP 500");

      const serialized = JSON.stringify(records);
      expect(serialized).not.toContain(url);
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain(key);
      expect(serialized).not.toContain("other-key");
    });

    it("logs hits and misses with the provider label and coordinates only", async () => {
      jest.useFakeTimers();
      jest.setSystemTime(1_000_000);
      const { http } = createHttp([httpResponse(200, { value: 1 })]);
      const { logger, records } = capturingLogger();
      const client = new CachedJsonClient(http, logger, "Open-Meteo");

      await client.get("key", "https://example.test/data", { latitude: 52.52, longitude: 13.4 });
      await client.get("key", "https://example.test/data", { latitude: 52.52, longitude: 13.4 });

      expect(records).toHaveLength(2);
      for (const record of records) {
        expect(record.level).toBe("debug");
        expect(record.obj).toEqual({
          latitude: 52.52,
          longitude: 13.4,
          provider: "Open-Meteo",
        });
        expect(record.obj).not.toHaveProperty("url");
      }
    });
  });

  describe("internal-only client", () => {
    it("is absent from the package barrel and contract inventory", () => {
      const coreRoot = join(import.meta.dir, "..");
      const barrel = readFileSync(join(coreRoot, "src/index.ts"), "utf8");
      const inventory = readFileSync(
        join(coreRoot, "../../scripts/contract-inventory.json"),
        "utf8",
      );

      expect(barrel).not.toContain("CachedJsonClient");
      expect(inventory).not.toContain("CachedJsonClient");
    });
  });
});
