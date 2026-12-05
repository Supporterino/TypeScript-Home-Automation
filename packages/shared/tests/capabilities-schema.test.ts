import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Capability, CapabilityValueType } from "../src/capabilities.js";
import { capabilitySchema } from "../src/capabilities-schema.js";

const SRC_DIR = join(import.meta.dir, "..", "src");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(container: Record<string, unknown>, key: string): string {
  const value = container[key];
  if (typeof value !== "string") {
    throw new Error(`expected a string at ${key}`);
  }
  return value;
}

function minimalCapability(overrides: Partial<Capability> = {}): Capability {
  return {
    kind: "switch",
    access: { readable: true, writable: true },
    valueType: "boolean",
    ...overrides,
  };
}

const BASE = { kind: "switch", access: { readable: true, writable: true }, valueType: "boolean" };

describe("capabilitySchema", () => {
  it("is a runtime companion to the Capability type", async () => {
    const source = await readFile(join(SRC_DIR, "capabilities-schema.ts"), "utf8");
    expect(source).toContain(
      'import type { Capability, CapabilityValueType } from "./capabilities.js";',
    );
    expect(source).not.toMatch(/(?:type|interface)\s+Capability\b/);
  });

  it("validates a minimal capability and preserves it", () => {
    const input = {
      kind: "switch",
      access: { readable: true, writable: true },
      valueType: "boolean",
    };
    const result = capabilitySchema.safeParse(input);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(input);
    }
  });

  it("validates every value type", () => {
    const cases: Record<CapabilityValueType, Capability> = {
      boolean: minimalCapability({ valueType: "boolean" }),
      numeric: minimalCapability({ valueType: "numeric" }),
      enum: minimalCapability({ valueType: "enum" }),
      text: minimalCapability({ valueType: "text" }),
      composite: minimalCapability({ valueType: "composite" }),
      list: minimalCapability({ valueType: "list" }),
      unknown: minimalCapability({ valueType: "unknown" }),
    };

    for (const [valueType, capability] of Object.entries(cases)) {
      const result = capabilitySchema.safeParse(capability);
      expect(result.success, `valueType ${valueType}`).toBe(true);
    }
  });

  it("rejects an unknown or missing value type", () => {
    expect(capabilitySchema.safeParse({ ...BASE, valueType: "number" }).success).toBe(false);
    expect(capabilitySchema.safeParse({ kind: "switch", access: BASE.access }).success).toBe(false);
  });

  it("validates the declared optional fields", () => {
    const capability: Capability = minimalCapability({
      name: "Brightness",
      property: "brightness",
      valueType: "numeric",
      range: { min: 0, max: 100 },
      step: 1,
      permittedValues: ["low", 50],
      unit: "%",
      raw: { source: "z2m" },
    });
    expect(capabilitySchema.safeParse(capability).success).toBe(true);
  });

  it("validates nested features recursively", () => {
    const capability = {
      kind: "color",
      access: { readable: true, writable: true },
      valueType: "composite",
      features: [
        {
          kind: "numeric",
          property: "brightness",
          access: { readable: true, writable: true },
          valueType: "numeric",
        },
        {
          kind: "boolean",
          property: "enabled",
          access: { readable: true, writable: true },
          valueType: "boolean",
          vendorFlag: "kept",
        },
      ],
    };

    const result = capabilitySchema.safeParse(capability);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.features).toHaveLength(2);
      expect(result.data.features?.[1]).toMatchObject({ vendorFlag: "kept" });
    }
  });

  it("rejects a malformed nested feature", () => {
    const result = capabilitySchema.safeParse({
      kind: "composite",
      access: { readable: true, writable: true },
      valueType: "composite",
      features: [{ kind: "numeric" }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects a malformed access", () => {
    expect(capabilitySchema.safeParse({ kind: "switch", valueType: "boolean" }).success).toBe(
      false,
    );
    expect(
      capabilitySchema.safeParse({
        kind: "switch",
        access: { readable: true },
        valueType: "boolean",
      }).success,
    ).toBe(false);
    expect(
      capabilitySchema.safeParse({
        kind: "switch",
        access: { readable: "yes", writable: true },
        valueType: "boolean",
      }).success,
    ).toBe(false);
  });

  it("accepts on/off values of the declared primitive types", () => {
    const pairs: Array<Pick<Capability, "valueOn" | "valueOff">> = [
      { valueOn: "ON", valueOff: 0 },
      { valueOn: true, valueOff: false },
      { valueOn: 1, valueOff: 0 },
    ];
    for (const pair of pairs) {
      expect(capabilitySchema.safeParse(minimalCapability(pair)).success).toBe(true);
    }
  });

  it("rejects malformed on/off values", () => {
    expect(capabilitySchema.safeParse({ ...BASE, valueOn: {} }).success).toBe(false);
    expect(capabilitySchema.safeParse({ ...BASE, valueOff: [] }).success).toBe(false);
    expect(capabilitySchema.safeParse({ ...BASE, valueOn: null }).success).toBe(false);
    expect(capabilitySchema.safeParse({ ...BASE, valueOff: null }).success).toBe(false);
  });

  it("keeps unknown extra keys through validation", () => {
    const capability = {
      ...minimalCapability(),
      vendorExtension: { scale: 2 },
      extraFlag: true,
      access: { readable: true, writable: true, protocol: "mqtt" },
      range: { min: 0, max: 100, resolution: 0.5 },
    };

    const result = capabilitySchema.safeParse(capability);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toMatchObject({
        vendorExtension: { scale: 2 },
        extraFlag: true,
        access: { protocol: "mqtt" },
        range: { resolution: 0.5 },
      });
    }
  });

  it("resolves the subpath under the development condition", async () => {
    const mod = await import("@ts-ha/shared/capabilities-schema");
    expect(typeof mod.capabilitySchema.safeParse).toBe("function");
  });

  it("maps the subpath development source to the built package files", async () => {
    const manifest: unknown = JSON.parse(
      await readFile(join(import.meta.dir, "..", "package.json"), "utf8"),
    );
    if (!isRecord(manifest) || !isRecord(manifest.exports)) {
      throw new Error("package.json has no exports map");
    }
    const entry = manifest.exports["./capabilities-schema"];
    if (!isRecord(entry)) {
      throw new Error("package.json has no ./capabilities-schema export");
    }
    const development = entry.development;
    if (!isRecord(development)) {
      throw new Error("the ./capabilities-schema export has no development condition");
    }

    expect(readString(development, "types")).toBe("./src/capabilities-schema.ts");
    const source = readString(development, "import");
    expect(source).toBe("./src/capabilities-schema.ts");

    const built = source.replace(/^\.\/src\//, "./dist/").replace(/\.ts$/, "");
    expect(readString(entry, "types")).toBe(`${built}.d.ts`);
    expect(readString(entry, "import")).toBe(`${built}.js`);
  });

  it("stays off the root barrel", async () => {
    const source = await readFile(join(SRC_DIR, "index.ts"), "utf8");
    expect(source).not.toContain("capabilities-schema");
    expect(source).not.toContain("capabilitySchema");
  });
});
