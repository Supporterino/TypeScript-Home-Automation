import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const MQTT_SERVICE = "../src/mqtt/mqtt-service.ts";
const MQTT_UTILS = "../src/mqtt/mqtt-utils.ts";
const DEVICE_REGISTRY = "../src/zigbee/device-registry.ts";
const Z2M_MAPPER = "../src/zigbee/z2m-mapper.ts";
const SOURCE_FILES = [MQTT_SERVICE, MQTT_UTILS, DEVICE_REGISTRY, Z2M_MAPPER] as const;

function source(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function lines(relativePath: string): string[] {
  return source(relativePath).split("\n");
}

describe("MQTT and Zigbee comment cleanup", () => {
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

  it("Comment Cleanup Scope: removes exported JSDoc longer than two sentences", () => {
    for (const file of SOURCE_FILES) {
      const blocks = source(file).match(/\/\*\*[\s\S]*?\*\//g) ?? [];
      for (const block of blocks) {
        expect(block.split("\n").length).toBeLessThanOrEqual(4);
      }
    }
  });

  it("Preserved Invariants and Markers: keeps MQTT topic, reconnect, lazy-parse, and credential notes", () => {
    const mqttService = source(MQTT_SERVICE);
    expect(mqttService).toContain("zigbee2mqttPrefix");
    expect(mqttService).toContain("/set");
    expect(mqttService).toContain("never logged");
    expect(mqttService).toContain("initial connect resolves, reconnect logs");
    expect(mqttService).toContain("zombie client");
    expect(mqttService).toContain("Lazy parse");
    expect(mqttService).toContain("raw: message.toString()");
    expect(mqttService).toContain("matching exact + wildcard handlers");

    const mqttUtils = source(MQTT_UTILS);
    expect(mqttUtils).toContain("exactly one level");
    expect(mqttUtils).toContain("zero or more remaining");
    expect(mqttUtils).toContain("must be last");
    expect(mqttUtils).toContain("subscribe time");
    expect(mqttUtils).toContain("delegates to `topicMatchesParts`");

    const registry = source(DEVICE_REGISTRY);
    expect(registry).toContain("zigbee2mqttPrefix");
    expect(registry).toContain("cold-start seed");
    expect(registry).toContain(".bak");
    expect(registry).toContain("half-applying");
    expect(registry).toContain("Malformed entries are skipped with a warning");
    expect(registry).toContain("Coordinator is never persisted");
    expect(registry).toContain("states → groups");
    expect(registry).toContain("snapshot corruption");
    expect(registry).toContain("cannot abort the save");
    expect(registry).toContain("__proto__");
    expect(registry).toContain("explicit `save()` only");
    expect(registry).toContain("persistence helper owns timer/chain/atomic write/logs");
    expect(registry).toContain("pre-stop enumeration");
    expect(registry).toContain("partial enumeration would prune");
    expect(registry).toContain("bare availability string");
    expect(registry).toContain("request a fresh device list");

    const mapper = source(Z2M_MAPPER);
    expect(mapper).toContain("rather than `@ts-ha/shared`");
    expect(mapper).toContain("published=1, set=2");
    expect(mapper).toContain("valueOn/valueOff");
    expect(mapper).toContain("default real boolean");
    expect(mapper).toContain("non-leaf, non-container");
    expect(mapper).toContain("non-array yields `[]`");
  });

  it("Comment-Sensitive Source Tests Stay Green: introduces no banned identifier and keeps required tokens", () => {
    const registry = source(DEVICE_REGISTRY);
    for (const banned of [
      "readJsonWithBackup",
      "writeJsonAtomically",
      "mkdir",
      "dirname",
      "scheduleSave",
      "flush(",
      "flushTimer",
      "saveChain",
      "scheduleFlush",
      "performSave",
    ]) {
      expect(registry).not.toContain(banned);
    }
    for (const required of [
      "new JsonFileStore(",
      "await this.persistence.load()",
      "await this.persistence.save()",
    ]) {
      expect(registry).toContain(required);
    }
  });

  it("Comment-Only Change: preserves runtime tokens while trimming comments", () => {
    const mqttService = source(MQTT_SERVICE);
    expect(mqttService).toContain("mqtt.connect(url, options)");
    expect(mqttService).toContain("this.resubscribeAll()");
    expect(mqttService).toContain("payload = { raw: message.toString() }");

    const mapper = source(Z2M_MAPPER);
    expect(mapper).toContain("if (!Array.isArray(exposes)) return [];");
    expect(mapper).toContain("capability.raw = expose;");
  });
});
