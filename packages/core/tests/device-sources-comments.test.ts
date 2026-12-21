import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const SOURCE_FILES = [
  "device-source.ts",
  "aggregate.ts",
  "device-state-store.ts",
  "device-event-bridge.ts",
  "qualified-id.ts",
  "command-validation.ts",
] as const;

function source(file: (typeof SOURCE_FILES)[number]): string {
  return readFileSync(new URL(`../src/device-sources/${file}`, import.meta.url), "utf8");
}

describe("device-source comment cleanup", () => {
  it("Comment Cleanup Scope: removes banners and keeps comment blocks within four lines", () => {
    for (const file of SOURCE_FILES) {
      const contents = source(file);
      expect(contents).not.toMatch(/\/\/\s*[-─=]{3,}/);
      expect(contents).not.toMatch(/^\s*\/\/\s*-{4,}/m);

      const blocks = contents.match(/\/\*[\s\S]*?\*\//g) ?? [];
      for (const block of blocks) {
        expect(block.split("\n").length, `${file} comment block`).toBeLessThanOrEqual(4);
      }
    }
  });

  it("Comment Cleanup Scope: keeps interface field comments to one line", () => {
    for (const file of SOURCE_FILES) {
      const contents = source(file);
      const interfaces = contents.match(/export interface \w+ \{[\s\S]*?\n\}/g) ?? [];
      for (const declaration of interfaces) {
        const comments = declaration.match(/\/\*\*[\s\S]*?\*\//g) ?? [];
        for (const comment of comments) {
          expect(comment.includes("\n"), `${file} interface field comment`).toBe(false);
        }
      }
    }
  });

  it("Comment-Only Change: keeps the exported device-source APIs intact", () => {
    const exportsByFile: Record<(typeof SOURCE_FILES)[number], string[]> = {
      "device-source.ts": [
        "export type DeviceChangeListener",
        "export type DeviceCommandOutcome",
        "export interface DeviceSource",
        "export function qualifyDeviceId",
      ],
      "aggregate.ts": ["export interface DeviceSourceStatus", "export class AggregateDeviceSource"],
      "device-state-store.ts": [
        "export interface DeviceStateRecord",
        "export interface DeviceStateStoreOptions",
        "export class DeviceStateStore",
      ],
      "device-event-bridge.ts": ["export function wireDeviceEvents"],
      "qualified-id.ts": [
        "export const QUALIFIED_ID_DELIMITER",
        "export function formatQualifiedId",
        "export interface ParsedQualifiedId",
        "export function parseQualifiedId",
      ],
      "command-validation.ts": [
        "export type CommandValidationResult",
        "export function flattenByProperty",
        "export function validateCommand",
        "export function translateCommandProperties",
      ],
    };

    for (const file of SOURCE_FILES) {
      const contents = source(file);
      for (const expectedExport of exportsByFile[file]) {
        expect(contents, `${file} should keep ${expectedExport}`).toContain(expectedExport);
      }
    }
  });

  it("Preserved Invariants and Markers: keeps durability, enumeration, and stamping notes", () => {
    const deviceSource = source("device-source.ts");
    expect(deviceSource).toContain("authoritative enumeration");
    expect(deviceSource).toContain("transiently empty");
    expect(deviceSource).toContain("must not be pruned");
    expect(deviceSource).toContain("omitted/undefined = not enumerated");
    expect(deviceSource).toContain("does not imply `start()` succeeded");
    expect(deviceSource).toContain("must not reach the device transport");
    expect(deviceSource).toContain("omitting is safe");

    const aggregate = source("aggregate.ts");
    expect(aggregate).toContain("Stamped by AggregateDeviceSource");
    expect(aggregate).toContain("without failing the others or this call");
    expect(aggregate).toContain("same order");
    expect(aggregate).toContain("including hidden devices");
    expect(aggregate).toContain("parse failure");
    expect(aggregate).toContain("must not be waited on");

    const store = source("device-state-store.ts");
    expect(store).toContain("seed, never an authority");
    expect(store).toContain("deliberately not persisted");
    expect(store).toContain("shallow-copying");
    expect(store).toContain("coalesced save");
    expect(store).toContain("restores each observation verbatim");
    expect(store).toContain("skips malformed records with a warning");
    expect(store).toContain("serialized by the shared helper");
    expect(store).toContain("unserializable value is skipped and logged");
    expect(store).toContain("Cancel any pending coalesced save and write immediately");
    expect(store).toContain("@default true");
    expect(store).toContain('@default "./device-state.json"');
    expect(store).toContain("@default 1000");

    const bridge = source("device-event-bridge.ts");
    expect(bridge).toContain("device_appeared");
    expect(bridge).toContain("device_state");
    expect(bridge).toContain("device_reachability");
    expect(bridge).toContain("available and enumerated");
    expect(bridge).toContain("retained list cannot authorize absence");
    expect(bridge).toContain("cannot reappear after restart");
    expect(bridge).toContain("ready-now sources");

    const qualifiedId = source("qualified-id.ts");
    expect(qualifiedId).toContain("@throws Error if `source` contains the delimiter");
    expect(qualifiedId).toContain("@throws Error if the identifier carries no delimiter");
    expect(qualifiedId).toContain("splitting on the first delimiter only");

    const validation = source("command-validation.ts");
    expect(validation).toContain("existing callers");
    expect(validation).toContain("declared on/off value");
    expect(validation).toContain("source-defined shape");
    expect(validation).toContain("without further enforcement");
    expect(validation).toContain("before transport");
    expect(validation).toContain("immediately before dispatch");
    expect(validation).toContain("overwrites an earlier one");
  });

  it("Comment-Sensitive Source Tests Stay Green: introduces no banned identifier", () => {
    const store = source("device-state-store.ts");
    expect(store).toContain("new JsonFileStore(");
    expect(store).toContain("this.persistence.load()");
    expect(store).toContain("this.persistence.save()");
    expect(store).toContain("this.persistence.flush()");
    expect(store).toContain("this.persistence.scheduleSave()");
    for (const banned of ["flushTimer", "saveChain", "scheduleFlush", "performSave"]) {
      expect(store).not.toContain(banned);
    }
  });

  it("Verification Gates Pass: keeps source files free of suppression comments", () => {
    for (const file of SOURCE_FILES) {
      const contents = source(file);
      expect(contents).not.toContain("@ts-ignore");
      expect(contents).not.toContain("@ts-nocheck");
      expect(contents).not.toContain("\r\n");
    }
  });
});
