import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { outputJson } from "../src/format.js";

const originalLog = console.log;

beforeEach(() => {
  console.log = mock(() => {}) as unknown as typeof console.log;
});

afterEach(() => {
  console.log = originalLog;
});

describe("outputJson", () => {
  it("the helper prints pretty JSON and reports that it printed", () => {
    const value = { count: 2, devices: [{ id: "lamp", reachable: true }] };
    const log = console.log as ReturnType<typeof mock>;

    expect(outputJson(true, value)).toBe(true);
    expect(log.mock.calls).toHaveLength(1);

    const [text] = log.mock.calls[0] ?? [];
    expect(text).toBe(JSON.stringify(value, null, 2));
  });

  it("the helper prints nothing when JSON output is off", () => {
    const log = console.log as ReturnType<typeof mock>;

    expect(outputJson(false, { count: 2 })).toBe(false);
    expect(log.mock.calls).toHaveLength(0);
  });

  it("nested output keeps two-space indentation and one trailing newline", () => {
    const log = console.log as ReturnType<typeof mock>;

    outputJson(true, { a: 1, b: [true, null] });

    expect(log.mock.calls).toHaveLength(1);
    const [text] = log.mock.calls[0] ?? [];
    expect(text).toBe('{\n  "a": 1,\n  "b": [\n    true,\n    null\n  ]\n}');
  });

  it("prints only once on a later true call after a false call", () => {
    const log = console.log as ReturnType<typeof mock>;

    expect(outputJson(false, { count: 1 })).toBe(false);
    expect(outputJson(true, { count: 2 })).toBe(true);

    expect(log.mock.calls).toHaveLength(1);
    const [text] = log.mock.calls[0] ?? [];
    expect(text).toBe(JSON.stringify({ count: 2 }, null, 2));
  });
});

describe("outputJson adoption", () => {
  it("No old JSON guard remains in the command modules", async () => {
    // This task converts automations.ts and devices.ts; sibling tasks own the rest.
    const sites = [
      ["automations.ts", 7],
      ["devices.ts", 6],
    ] as const;

    for (const [file, count] of sites) {
      const source = await readFile(join(import.meta.dir, `../src/commands/${file}`), "utf-8");
      expect(source).not.toContain("if (json) {");
      const guards = source.match(/if \(outputJson\(json, [^)]+\)\) return;/g) ?? [];
      expect(guards).toHaveLength(count);
    }
  });
});
