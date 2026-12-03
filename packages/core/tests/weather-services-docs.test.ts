import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";

async function readDoc(relativePath: string): Promise<string> {
  return readFile(new URL(`../../../${relativePath}`, import.meta.url), "utf8");
}

function cachingNote(doc: string): string {
  const lines = doc.split("\n");
  const start = lines.findIndex((line) => line.startsWith("> **Caching:**"));
  const note: string[] = [];
  for (const line of lines.slice(start)) {
    if (!line.startsWith(">")) {
      break;
    }
    note.push(line.replace(/^>\s?/, ""));
  }
  return note.join(" ").replace(/\s+/g, " ");
}

describe("weather caching documentation", () => {
  it("states repeated calls for the same key reuse the response (5-minute TTL)", async () => {
    const note = cachingNote(await readDoc("docs/services/weather.md"));

    expect(note).toContain("5 minutes");
    expect(note).toContain("repeated calls inside the window return the cached result");
  });

  it("states a location override bypasses another location's cache", async () => {
    const note = cachingNote(await readDoc("docs/services/weather.md"));

    expect(note).toContain("never served another location's cached response");
  });

  it("states Open-Meteo does not serve a shorter forecast (key includes the horizon)", async () => {
    const note = cachingNote(await readDoc("docs/services/weather.md"));

    expect(note).toContain(
      "Open-Meteo entries are keyed by the resolved coordinates and the forecast horizon (`forecastDays`)",
    );
    expect(note).toContain("OpenWeatherMap entries are keyed by the resolved coordinates");
  });

  it("states the CachedJsonClient is shared by providers and internal to @ts-ha/core", async () => {
    const note = cachingNote(await readDoc("docs/services/weather.md"));

    expect(note).toContain("shared internal `CachedJsonClient` in `@ts-ha/core`");
  });

  it("states a provider error throws and is not cached", async () => {
    const note = cachingNote(await readDoc("docs/services/weather.md"));

    expect(note).toContain("a provider error is thrown rather than cached");
  });

  it("keeps the caching note free of provider URLs and API keys", async () => {
    const note = cachingNote(await readDoc("docs/services/weather.md"));

    expect(note).not.toMatch(
      /api\.open-meteo\.com|api\.openweathermap\.org|\/v1\/forecast|\/data\/3\.0\/onecall|appid|lat=|lon=|API key/,
    );
  });

  it("lists cached-json-client.ts in the core http architecture row", async () => {
    const architecture = await readDoc("docs/architecture.md");

    expect(architecture).toContain(
      "| `packages/core/src/http/` | `cached-json-client.ts`, `http-server.ts`, `http-client.ts` |",
    );
  });

  it("names the internal CachedJsonClient in the HttpClient note", async () => {
    const architecture = await readDoc("docs/architecture.md");

    expect(architecture).toContain("`CachedJsonClient`");
  });
});
