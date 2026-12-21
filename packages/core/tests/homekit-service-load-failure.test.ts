/**
 * `HomekitService.onStart()` when `hap-nodejs` cannot be loaded. Run in a child Bun
 * process so the throwing `hap-nodejs` module mock cannot leak into other test files.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const HAP_LOAD_ERROR = "native crypto cipher unavailable";

interface LoadFailureScenario {
  failure: { level: number; msg: string; errMessage: string | null } | null;
  running: boolean;
  state: {
    bridge: unknown;
    catalog: unknown;
    catalogSource: unknown;
    catalogRestoredIdsSize: number;
    sourcesLength: number;
    publishTarget: unknown;
    readyTimer: unknown;
    deviceSourcesStarted: unknown;
    stopSignal: unknown;
  };
  files: string[];
}

/** Build the scenario script run in the child process. */
function buildScenarioScript(): string {
  const homekitServicePath = resolve(import.meta.dir, "../src/services/homekit-service.js");
  const aggregatePath = resolve(import.meta.dir, "../src/device-sources/aggregate.js");
  return `
import { mock } from "bun:test";
import { readdir } from "node:fs/promises";

const HAP_LOAD_ERROR = ${JSON.stringify(HAP_LOAD_ERROR)};

mock.module("hap-nodejs", () => {
  throw new Error(HAP_LOAD_ERROR);
});

const { HomekitService } = await import(${JSON.stringify(homekitServicePath)});
const { AggregateDeviceSource } = await import(${JSON.stringify(aggregatePath)});

const records: { level: number; msg: string; errMessage: string | null }[] = [];
const logger = {
  trace: () => {},
  debug: () => {},
  info: (_obj: unknown, msg: string) => records.push({ level: 30, msg, errMessage: null }),
  warn: (_obj: unknown, msg: string) => records.push({ level: 40, msg, errMessage: null }),
  error: (obj: unknown, msg: string) => {
    const err = obj && typeof obj === "object" && "err" in obj ? (obj as { err?: unknown }).err : undefined;
    records.push({
      level: 50,
      msg,
      errMessage: err instanceof Error ? err.message : null,
    });
  },
  fatal: () => {},
};

const persistPath = process.env.HAP_LOAD_FAILURE_PERSIST_PATH ?? "";
const visibility = { isHidden: () => false };
const devices = new AggregateDeviceSource([], visibility, logger);
const svc = new HomekitService(
  logger,
  devices,
  { pinCode: "031-45-154", persistPath, readyTimeoutMs: 10 },
  visibility,
);

await svc.onStart({});

const failure = records.find(
  (record) => record.msg === "hap-nodejs failed to load — HomeKit bridge cannot start.",
);

console.log(JSON.stringify({
  failure: failure ?? null,
  running: svc.getStatus().running,
  state: {
    bridge: svc.bridge ?? null,
    catalog: svc.catalog ?? null,
    catalogSource: svc.catalogSource ?? null,
    catalogRestoredIdsSize: svc.catalogRestoredIds.size,
    sourcesLength: svc.sources.length,
    publishTarget: svc.publishTarget ?? null,
    readyTimer: svc.readyTimer ?? null,
    deviceSourcesStarted: svc.deviceSourcesStarted ?? null,
    stopSignal: svc.stopSignal ?? null,
  },
  files: await readdir(persistPath),
}));
`;
}

describe("HomekitService hap-nodejs load failure", () => {
  let persistPath: string;

  beforeEach(async () => {
    persistPath = await mkdtemp(join(tmpdir(), "ts-ha-homekit-load-failure-"));
  });

  afterEach(async () => {
    await rm(persistPath, { recursive: true, force: true });
  });

  it("HAP load failure returns before preparing anything", async () => {
    const result = Bun.spawnSync({
      cmd: [process.execPath, "--conditions=development", "--eval", buildScenarioScript()],
      cwd: resolve(import.meta.dir, ".."),
      env: { ...process.env, HAP_LOAD_FAILURE_PERSIST_PATH: persistPath },
    });
    const stdout = new TextDecoder().decode(result.stdout);
    const stderr = new TextDecoder().decode(result.stderr);
    expect(result.exitCode, stderr || stdout).toBe(0);

    const scenario = JSON.parse(stdout) as LoadFailureScenario;

    expect(scenario.failure?.msg).toBe("hap-nodejs failed to load — HomeKit bridge cannot start.");
    expect(scenario.failure?.level).toBe(50);
    expect(scenario.failure?.errMessage).toBe(HAP_LOAD_ERROR);
    expect(scenario.running).toBe(false);
    expect(scenario.state.bridge).toBeNull();
    expect(scenario.state.catalog).toBeNull();
    expect(scenario.state.catalogSource).toBeNull();
    expect(scenario.state.catalogRestoredIdsSize).toBe(0);
    expect(scenario.state.sourcesLength).toBe(0);
    expect(scenario.state.publishTarget).toBeNull();
    expect(scenario.state.readyTimer).toBeNull();
    expect(scenario.state.deviceSourcesStarted).toBeNull();
    expect(scenario.state.stopSignal).toBeNull();
    expect(scenario.files).toEqual([]);
    expect(await readdir(persistPath)).toEqual([]);
  });
});
