import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const SOURCE_FILES = {
  energy: "../src/energy/energy-aggregator.ts",
  aqara: "../src/devices/aqara-h1-automation.ts",
  styrbar: "../src/devices/ikea-styrbar-automation.ts",
  rodret: "../src/devices/ikea-rodret-automation.ts",
} as const;

type SourceKey = keyof typeof SOURCE_FILES;

function source(key: SourceKey): string {
  return readFileSync(new URL(SOURCE_FILES[key], import.meta.url), "utf8");
}

const KEYS = Object.keys(SOURCE_FILES) as SourceKey[];

describe("energy and device automation comment cleanup", () => {
  it("Comment Cleanup Scope: removes banners and keeps every comment block within four lines", () => {
    for (const key of KEYS) {
      const contents = source(key);
      expect(contents, `${key} section banner`).not.toMatch(/\/\/\s*[-─=]{3,}/);
      expect(contents, `${key} repeated handler stub`).not.toContain("Override to handle.");

      const blocks = contents.match(/\/\*[\s\S]*?\*\//g) ?? [];
      for (const block of blocks) {
        expect(block.split("\n").length, `${key} comment block`).toBeLessThanOrEqual(4);
      }
    }
  });

  it("Comment Cleanup Scope: compresses exported JSDoc and deduplicates handler stubs", () => {
    const energy = source("energy");
    expect(energy).not.toContain("Home-wide energy aggregation. Samples");
    expect(energy).toContain("export interface EnergyAggregatorOptions");
    expect(energy).toContain("export class EnergyAggregator");

    for (const [key, handlerCount] of [
      ["aqara", 12],
      ["styrbar", 11],
      ["rodret", 5],
    ] as const) {
      const contents = source(key);
      const handlers = contents.match(/protected async on\w+\(\): Promise<void> \{\}/g) ?? [];
      expect(handlers.length, `${key} handler count`).toBe(handlerCount);
    }
  });

  it("Comment-Only Change: keeps exports, switch cases, and handler methods intact", () => {
    const energy = source("energy");
    for (const expected of [
      "export interface EnergyAggregatorOptions",
      "export class EnergyAggregator",
      "start(): void",
      "stop(): void",
      "snapshot(): EnergyData",
      "sample(): void",
      "flattenByProperty(device.capabilities)",
    ]) {
      expect(energy).toContain(expected);
    }

    const aqara = source("aqara");
    expect(aqara).toContain("export abstract class AqaraH1Automation extends Automation");
    for (const expected of [
      'case "single_left":',
      'case "double_left":',
      'case "triple_left":',
      'case "hold_left":',
      'case "single_right":',
      'case "double_right":',
      'case "triple_right":',
      'case "hold_right":',
      'case "single_both":',
      'case "double_both":',
      'case "triple_both":',
      'case "hold_both":',
    ]) {
      expect(aqara).toContain(expected);
    }

    const styrbar = source("styrbar");
    expect(styrbar).toContain("export abstract class IkeaStyrbarAutomation extends Automation");
    for (const expected of [
      'case "on":',
      'case "off":',
      'case "brightness_move_up":',
      'case "brightness_move_down":',
      'case "brightness_stop":',
      'case "arrow_left_click":',
      'case "arrow_left_hold":',
      'case "arrow_left_release":',
      'case "arrow_right_click":',
      'case "arrow_right_hold":',
      'case "arrow_right_release":',
    ]) {
      expect(styrbar).toContain(expected);
    }

    const rodret = source("rodret");
    expect(rodret).toContain("export abstract class IkeaRodretAutomation extends Automation");
    for (const expected of [
      'case "on":',
      'case "off":',
      'case "brightness_move_up":',
      'case "brightness_move_down":',
      'case "brightness_stop":',
    ]) {
      expect(rodret).toContain(expected);
    }
  });

  it("Preserved Invariants and Markers: keeps lookup, ring, snapshot, and button semantics notes", () => {
    const energy = source("energy");
    expect(energy).toContain("Nesting into `features` matters");
    expect(energy).toContain("Zigbee2MQTT puts power/energy on a composite");
    expect(energy).toContain("top-level scan would drop them from totals");
    expect(energy).toContain("same flattening the validator and web UI use");
    expect(energy).toContain("cumulative ring keeps one sample beyond the power");
    expect(energy).toContain("spans the whole retention window");
    expect(energy).toContain("zero totals with no metering devices");
    expect(energy).toContain("`windowMinutes` appears");
    expect(energy).toContain("`usageWh`/`coveredMinutes` are absent (not zero)");
    expect(energy).toContain(
      "only devices present at both ends contribute, so dropouts leave the window",
    );
    expect(energy).toContain("no-op when history is disabled");
    expect(energy).toContain("`historyMinutes === 0`");
    expect(energy).toContain("omitted, not zeroed");
    expect(energy).toContain("reading is never zero");
    expect(energy).toContain("`available: false` with readings withheld");
    expect(energy).toContain("unknown units warn and exclude");
    for (const unit of ["Wh: 1", "kWh: 1000", "MWh: 1_000_000", "mWh: 0.001"]) {
      expect(energy).toContain(unit);
    }

    const triggersNote =
      "Getter so the subclass's `remoteName` is available (abstract properties aren't set in super).";
    expect(source("aqara")).toContain(triggersNote);
    expect(source("styrbar")).toContain(triggersNote);
    expect(source("rodret")).toContain(triggersNote);

    expect(source("aqara")).toContain(
      "Left/right/both buttons: single, double, triple tap and hold handlers; override as needed.",
    );
    expect(source("styrbar")).toContain(
      "Top/bottom: on, off, brightness move up/down, stop. Left/right arrows: click, hold, release.",
    );
    expect(source("rodret")).toContain("Top/bottom: on, off, brightness move up/down, stop.");
    for (const key of ["aqara", "styrbar", "rodret"] as const) {
      expect(source(key)).toContain("unhandled actions are a no-op");
    }
  });

  it("Comment-Sensitive Source Tests Stay Green: keeps behavior tokens and no banned identifier", () => {
    const energy = source("energy");
    expect(energy).toContain("readFiniteNumber");
    expect(energy).toContain("toWattHours");
    expect(energy).toContain("this.compute()");

    for (const key of KEYS) {
      expect(source(key)).not.toContain(" as any");
      expect(source(key)).not.toContain(": any");
      expect(source(key)).not.toContain("Override to handle.");
      expect(source(key)).not.toContain("Called on ");
    }
  });

  it("Verification Gates Pass: keeps files LF-only and free of suppression comments", () => {
    for (const key of KEYS) {
      const contents = source(key);
      expect(contents, `${key} CRLF`).not.toContain("\r\n");
      expect(contents, `${key} ts-ignore`).not.toContain("@ts-ignore");
      expect(contents, `${key} ts-nocheck`).not.toContain("@ts-nocheck");
    }
  });
});
