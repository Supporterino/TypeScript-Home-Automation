import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { readFile } from "node:fs/promises";
import type { DebugClient } from "../src/client.js";
import { deleteState, getState, listState, setState } from "../src/commands/state.js";

const originalLog = console.log;
const originalError = console.error;
const originalExit = process.exit;

const state: Record<string, unknown> = { night_mode: true, "motion-light:on": false };

function createClient(overrides: Partial<Record<string, unknown>> = {}): DebugClient {
  return {
    listState: mock(async () => ({ state, count: Object.keys(state).length })),
    getState: mock(async (key: string) => {
      const exists = key in state;
      return { key, value: exists ? state[key] : null, exists };
    }),
    setState: mock(async (key: string, value: unknown) => ({ key, value, previous: null })),
    deleteState: mock(async (key: string) => ({ key, deleted: key in state })),
    ...overrides,
  } as unknown as DebugClient;
}

function output(mockFn: ReturnType<typeof mock>): string {
  return mockFn.mock.calls.map((call) => call.join(" ")).join("\n");
}

function loggedJson(): unknown {
  const log = console.log as ReturnType<typeof mock>;
  expect(log.mock.calls).toHaveLength(1);
  return JSON.parse(String(log.mock.calls[0]?.[0]));
}

beforeEach(() => {
  console.log = mock(() => {}) as unknown as typeof console.log;
  console.error = mock(() => {}) as unknown as typeof console.error;
});

afterEach(() => {
  console.log = originalLog;
  console.error = originalError;
  process.exit = originalExit;
});

describe("state commands", () => {
  it("lists state entries", async () => {
    const client = createClient();

    await listState(client, false);

    expect(output(console.log as ReturnType<typeof mock>)).toContain("night_mode");
  });

  it("still emits the same JSON for a state listing with --json", async () => {
    const client = createClient();

    await listState(client, true);

    expect(loggedJson()).toEqual({ state, count: 2 });
  });

  it("still emits the same JSON for a state entry with --json", async () => {
    const client = createClient();

    await getState(client, "night_mode", true);

    expect(loggedJson()).toEqual({ key: "night_mode", value: true, exists: true });
  });

  it("still emits the same JSON for a missing state key with --json", async () => {
    const client = createClient();
    const exit = mock((code?: number) => {
      throw new Error(`exit:${code}`);
    });
    process.exit = exit as unknown as typeof process.exit;

    await getState(client, "missing", true);

    expect(exit).not.toHaveBeenCalled();
    expect(loggedJson()).toEqual({ key: "missing", value: null, exists: false });
  });

  it("still emits the same JSON for a state write with --json", async () => {
    const client = createClient();

    await setState(client, "night_mode", "false", true);

    expect(loggedJson()).toEqual({ key: "night_mode", value: false, previous: null });
  });

  it("still emits the same JSON for a state deletion with --json", async () => {
    const client = createClient();

    await deleteState(client, "night_mode", true);

    expect(loggedJson()).toEqual({ key: "night_mode", deleted: true });
  });
});

describe("command JSON guards", () => {
  it("keeps no old JSON guard logging JSON.stringify(..., null, 2) in the rooms and state modules", async () => {
    for (const file of ["rooms.ts", "state.ts"]) {
      const source = await readFile(new URL(`../src/commands/${file}`, import.meta.url), "utf8");

      expect(source).not.toMatch(/if \(json\) \{/);
      expect(source).not.toMatch(/JSON\.stringify\(/);
    }
  });
});
