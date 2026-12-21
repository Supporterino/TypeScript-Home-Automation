import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SERVICE_FILES = [
  "shelly-service.ts",
  "nanoleaf-service.ts",
  "ntfy-notification-service.ts",
  "open-meteo-service.ts",
  "openweathermap-service.ts",
];

function readService(file: string): string {
  return readFileSync(join(import.meta.dir, `../src/services/${file}`), "utf8");
}

describe("service comment cleanup", () => {
  it("Comment Cleanup Scope: removes banners and keeps comment blocks within four lines", () => {
    for (const file of SERVICE_FILES) {
      const source = readService(file);
      expect(source).not.toMatch(/^\s*\/\/\s*-{4,}/m);
      expect(source).not.toContain("// ─");
      expect(source).not.toContain("@example");

      const blocks = source.match(/\/\*[\s\S]*?\*\//g) ?? [];
      for (const block of blocks) {
        expect(block.split("\n").length).toBeLessThanOrEqual(4);
      }
    }
  });

  it("Preserved Invariants and Markers: keeps @internal markers and credential notes", () => {
    const shelly = readService("shelly-service.ts");
    expect(shelly.match(/@internal/g)?.length).toBe(3);

    const nanoleaf = readService("nanoleaf-service.ts");
    expect(nanoleaf).toContain("never exposed or logged");

    const ntfy = readService("ntfy-notification-service.ts");
    expect(ntfy).toContain("Authorization header and never logged");

    const owm = readService("openweathermap-service.ts");
    expect(owm).toContain("appid");
    expect(owm).toContain("must never be logged");
  });

  it("Comment-Sensitive Source Tests Stay Green: weather services avoid banned cache identifiers", () => {
    for (const file of ["open-meteo-service.ts", "openweathermap-service.ts"]) {
      const source = readService(file);
      expect(source).not.toContain("cacheTtlMs");
      expect(source).not.toContain("fetchedAt");
      expect(source).not.toContain("fetchData");
      expect(source).not.toContain("fetchOneCall");
      expect(source).not.toMatch(/\bthis\.cache\b|\bcache\s*\??\s*[:=]/);
      expect(source).toContain("CachedJsonClient");
    }
  });
});
