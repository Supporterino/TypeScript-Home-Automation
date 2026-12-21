import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const SOURCE_FILES = [
  "../src/services/homekit-accessory-catalog.ts",
  "../src/services/homekit-accessory-factory.ts",
  "../src/services/homekit-descriptor-factory.ts",
] as const;

function source(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function lines(relativePath: string): string[] {
  return source(relativePath).split("\n");
}

describe("HomeKit comment cleanup", () => {
  it("Comment Cleanup Scope: removes section banners", () => {
    for (const file of SOURCE_FILES) {
      expect(source(file)).not.toMatch(/\/\/\s*[-─=]{3,}/);
    }
  });

  it("Comment Cleanup Scope: keeps comment blocks within four lines and inline comments to one line", () => {
    for (const file of SOURCE_FILES) {
      let blockLength = 0;
      let inlineRun = 0;
      for (const [index, line] of lines(file).entries()) {
        const trimmed = line.trim();
        const isComment =
          trimmed.startsWith("//") ||
          trimmed.startsWith("/*") ||
          trimmed.startsWith("*") ||
          trimmed.startsWith("*/");
        if (!isComment) {
          blockLength = 0;
          inlineRun = 0;
          continue;
        }
        blockLength += 1;
        if (trimmed.startsWith("//")) {
          inlineRun += 1;
          expect(inlineRun, `${file}:${index + 1} inline comment run`).toBeLessThanOrEqual(1);
        } else {
          inlineRun = 0;
        }
        expect(blockLength, `${file}:${index + 1} comment block`).toBeLessThanOrEqual(4);
      }
    }
  });

  it("Preserved Invariants and Markers: keeps HomeKit identity and durability notes", () => {
    const catalog = source(SOURCE_FILES[0]);
    expect(catalog).toContain("identity is frozen");
    expect(catalog).toContain("first entry in file order");
    expect(catalog).toContain("persistPath");
    expect(catalog).toContain(".bak");
    expect(catalog).toContain("unavailable");

    const descriptorFactory = source(SOURCE_FILES[2]);
    expect(descriptorFactory).toContain("uuidSeedFor");
    expect(descriptorFactory).toContain("explicitUuid");
    expect(descriptorFactory).toContain("Zigbee");
    expect(descriptorFactory).toContain("Shelly");
  });

  it("Comment-Sensitive Source Tests Stay Green: introduces no banned identifier", () => {
    const catalog = source(SOURCE_FILES[0]);
    for (const banned of [
      "flushTimer",
      "saveChain",
      "scheduleFlush",
      "performSave",
      "performWrite",
      "write(",
      "isPersistedCapability",
      "isOnOffValue",
      "isCapabilityValueType",
      "CAPABILITY_VALUE_TYPES",
    ]) {
      expect(catalog).not.toContain(banned);
    }
  });
});
