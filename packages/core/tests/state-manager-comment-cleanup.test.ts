import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const STATE_MANAGER = "../src/state/state-manager.ts";
const JSON_PERSISTENCE = "../src/state/json-persistence.ts";
const SOURCE_FILES = [STATE_MANAGER, JSON_PERSISTENCE] as const;

function source(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function lines(relativePath: string): string[] {
  return source(relativePath).split("\n");
}

describe("State persistence comment cleanup", () => {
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

  it("Preserved Invariants and Markers: keeps write-behind, serialization, durability, and reserved-namespace notes", () => {
    const stateManager = source(STATE_MANAGER);
    expect(stateManager).toContain("coalesced save");
    expect(stateManager).toContain("concurrent calls are serialized");
    expect(stateManager).toContain("reserved internal namespace");
    expect(stateManager).toContain("@throws {Error}");
    expect(stateManager).toContain("@default true");
    expect(stateManager).toContain('@default "./state.json"');
    expect(stateManager).toContain("@default 1000");
    expect(stateManager).toContain("graceful shutdown");
    expect(stateManager).toContain("JSON.stringify for objects/arrays");
    expect(stateManager).toContain("each entry individually");

    const persistence = source(JSON_PERSISTENCE);
    expect(persistence).toContain("temp file, `fsync`, `.bak` backup, then atomic rename");
    expect(persistence).toContain("falling back to `.bak`");
    expect(persistence).toContain("serialized saves");
    expect(persistence).toContain("never rejects");
    expect(persistence).toContain("Unref");
    expect(persistence).toContain("@default () => this.save()");
  });

  it("Comment-Sensitive Source Tests Stay Green: introduces no banned identifier and keeps required tokens", () => {
    const stateManager = source(STATE_MANAGER);
    for (const banned of [
      "flushTimer",
      "saveChain",
      "scheduleFlush",
      "performSave",
      "readJsonWithBackup",
      "writeJsonAtomically",
    ]) {
      expect(stateManager).not.toContain(banned);
    }
    for (const required of [
      "new JsonFileStore(",
      "await this.persistence.load()",
      "await this.persistence.save()",
      "await this.persistence.flush()",
      "this.persistence.scheduleSave()",
    ]) {
      expect(stateManager).toContain(required);
    }
  });
});
