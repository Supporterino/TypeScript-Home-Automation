import { describe, expect, it, mock } from "bun:test";
import { readFileSync } from "node:fs";
import pino, { type Logger } from "pino";
import type { CoreContext, ServicePlugin } from "../src/services/service-plugin.js";
import { ServiceRegistry } from "../src/services/service-registry.js";

const logger = pino({ level: "silent" });

interface FakeService {
  doWork: () => string;
}

function makeFake(value = "ok"): FakeService {
  return { doWork: () => value };
}

function makeCoreContext(): CoreContext {
  return { http: {} as unknown as CoreContext["http"], logger, deviceRegistry: null };
}

describe("ServiceRegistry", () => {
  describe("get", () => {
    it("returns null when service is not registered", () => {
      const registry = new ServiceRegistry();
      expect(registry.get("missing")).toBeNull();
    });

    it("returns the registered service", () => {
      const registry = new ServiceRegistry();
      const svc = makeFake();
      registry.register("svc", svc);
      expect(registry.get<FakeService>("svc")).toBe(svc);
    });
  });

  describe("getOrThrow", () => {
    it("returns the registered service without null-check", () => {
      const registry = new ServiceRegistry();
      const svc = makeFake();
      registry.register("svc", svc);
      const result = registry.getOrThrow<FakeService>("svc");
      expect(result).toBe(svc);
    });

    it("throws a descriptive error when service is not registered", () => {
      const registry = new ServiceRegistry();
      expect(() => registry.getOrThrow("missing")).toThrow(`Service "missing" is not registered`);
    });

    it("error message mentions createEngine", () => {
      const registry = new ServiceRegistry();
      expect(() => registry.getOrThrow("shelly")).toThrow("createEngine");
    });
  });

  describe("use", () => {
    it("calls the callback with the service and returns its result", () => {
      const registry = new ServiceRegistry();
      const svc = makeFake("hello");
      registry.register("svc", svc);
      const result = registry.use<FakeService, string>("svc", (s) => s.doWork());
      expect(result).toBe("hello");
    });

    it("returns undefined when the service is not registered", () => {
      const registry = new ServiceRegistry();
      const fn = mock(() => "called");
      const result = registry.use<FakeService, string>("missing", fn);
      expect(result).toBeUndefined();
      expect(fn).not.toHaveBeenCalled();
    });

    it("does not call the callback when the service is absent", () => {
      const registry = new ServiceRegistry();
      const fn = mock((_s: FakeService) => "x");
      registry.use<FakeService, string>("absent", fn);
      expect(fn).toHaveBeenCalledTimes(0);
    });

    it("forwards async callbacks and returns the promise", async () => {
      const registry = new ServiceRegistry();
      const svc = makeFake("async-result");
      registry.register("svc", svc);
      const result = await registry.use<FakeService, Promise<string>>("svc", (s) =>
        Promise.resolve(s.doWork()),
      );
      expect(result).toBe("async-result");
    });

    it("composes with ?? to provide a fallback", () => {
      const registry = new ServiceRegistry();
      const result = registry.use<FakeService, boolean>("missing", () => true) ?? false;
      expect(result).toBe(false);
    });
  });

  describe("plugin lifecycle", () => {
    it("continues past a hanging plugin onStart after the timeout", async () => {
      // Short timeout so the test does not hang on the never-settling plugin.
      const registry = new ServiceRegistry(50);
      registry.setLogger(logger);

      const hanging: ServicePlugin = {
        serviceKey: "hanging",
        onStart: () => new Promise<void>(() => {}), // never resolves
      };
      let secondStarted = false;
      const second: ServicePlugin = {
        serviceKey: "second",
        onStart: async () => {
          secondStarted = true;
        },
      };
      registry.register("hanging", hanging);
      registry.register("second", second);

      await registry.startAll(makeCoreContext());

      expect(secondStarted).toBe(true);
    });

    it("stops plugins in reverse registration order", async () => {
      const registry = new ServiceRegistry();
      registry.setLogger(logger);

      const order: string[] = [];
      const makePlugin = (key: string): ServicePlugin => ({
        serviceKey: key,
        onStop: async () => {
          order.push(key);
        },
      });
      registry.register("a", makePlugin("a"));
      registry.register("b", makePlugin("b"));
      registry.register("c", makePlugin("c"));

      await registry.stopAll();

      expect(order).toEqual(["c", "b", "a"]);
    });

    it("continues past a hanging plugin onStop after the timeout", async () => {
      const registry = new ServiceRegistry(50);
      registry.setLogger(logger);

      let firstStopped = false;
      const first: ServicePlugin = {
        serviceKey: "first",
        onStop: async () => {
          firstStopped = true;
        },
      };
      const hanging: ServicePlugin = {
        serviceKey: "hanging",
        onStop: () => new Promise<void>(() => {}), // never resolves
      };
      // Registered first -> hanging; reverse stop order means hanging stops
      // first (times out), then first still stops.
      registry.register("first", first);
      registry.register("hanging", hanging);

      await registry.stopAll();

      expect(firstStopped).toBe(true);
    });

    it("calls onEngineReady exactly once per notification, never during startAll", async () => {
      const registry = new ServiceRegistry();
      registry.setLogger(logger);

      const onEngineReady = mock(async (_context: CoreContext) => {});
      registry.register("ready", { serviceKey: "ready", onEngineReady } satisfies ServicePlugin);

      await registry.startAll(makeCoreContext());
      expect(onEngineReady).toHaveBeenCalledTimes(0);

      await registry.notifyEngineReady(makeCoreContext());
      expect(onEngineReady).toHaveBeenCalledTimes(1);
    });

    it("skips plugins that do not define onEngineReady", async () => {
      const registry = new ServiceRegistry();
      registry.setLogger(logger);

      const onEngineReady = mock(async (_context: CoreContext) => {});
      // A plugin with only a lifecycle hook other than onEngineReady, plus a
      // plain service: neither may be called or throw.
      registry.register("start-only", {
        serviceKey: "start-only",
        onStart: async () => {},
      } satisfies ServicePlugin);
      registry.register("plain", makeFake());
      registry.register("ready", { serviceKey: "ready", onEngineReady } satisfies ServicePlugin);

      await registry.notifyEngineReady(makeCoreContext());

      expect(onEngineReady).toHaveBeenCalledTimes(1);
    });

    it("passes a child logger bound to the service key", async () => {
      const registry = new ServiceRegistry();
      registry.setLogger(logger);

      let received: CoreContext | null = null;
      const onEngineReady = mock(async (context: CoreContext) => {
        received = context;
      });
      registry.register("probe", { serviceKey: "probe", onEngineReady } satisfies ServicePlugin);

      await registry.notifyEngineReady(makeCoreContext());

      expect(received).not.toBeNull();
      const pluginContext = received as unknown as CoreContext;
      expect(pluginContext.logger).not.toBe(logger);
      expect(pluginContext.logger.bindings().service).toBe("probe");
    });

    it("supplies no deviceSourcesStarted signal when the service runs outside the engine", async () => {
      const registry = new ServiceRegistry();
      registry.setLogger(logger);

      let startedSignal: unknown = "unset";
      let readySignal: unknown = "unset";
      registry.register("probe", {
        serviceKey: "probe",
        onStart: async (context) => {
          startedSignal = context.deviceSourcesStarted;
        },
        onEngineReady: async (context) => {
          readySignal = context.deviceSourcesStarted;
        },
      } satisfies ServicePlugin);

      const context = makeCoreContext();
      await registry.startAll(context);
      await registry.notifyEngineReady(context);

      expect(startedSignal).toBeUndefined();
      expect(readySignal).toBeUndefined();
    });

    it("logs a timeout for a hanging onEngineReady without failing", async () => {
      const registry = new ServiceRegistry(50);
      const errorLog = mock((..._args: unknown[]) => {});
      registry.setLogger({
        debug: mock(() => {}),
        info: mock(() => {}),
        error: errorLog,
      } as unknown as Logger);

      const hanging: ServicePlugin = {
        serviceKey: "hanging",
        onEngineReady: () => new Promise<void>(() => {}), // never resolves
      };
      let secondNotified = false;
      const second: ServicePlugin = {
        serviceKey: "second",
        onEngineReady: async () => {
          secondNotified = true;
        },
      };
      registry.register("hanging", hanging);
      registry.register("second", second);

      await registry.notifyEngineReady(makeCoreContext());

      expect(secondNotified).toBe(true);
      expect(errorLog).toHaveBeenCalled();
    });

    it("isolates a rejecting onEngineReady so the remaining plugins are notified", async () => {
      const registry = new ServiceRegistry();
      registry.setLogger(logger);

      const failing: ServicePlugin = {
        serviceKey: "failing",
        onEngineReady: () => Promise.reject(new Error("engine-ready boom")),
      };
      let secondNotified = false;
      const second: ServicePlugin = {
        serviceKey: "second",
        onEngineReady: async () => {
          secondNotified = true;
        },
      };
      registry.register("failing", failing);
      registry.register("second", second);

      await registry.notifyEngineReady(makeCoreContext());

      expect(secondNotified).toBe(true);
    });
  });

  describe("source comments", () => {
    const files = [
      "../src/services/prometheus-metrics-service.ts",
      "../src/services/capability-detection.ts",
      "../src/services/service-plugin.ts",
      "../src/services/service-registry.ts",
    ] as const;

    function source(relativePath: string): string {
      return readFileSync(new URL(relativePath, import.meta.url), "utf8");
    }

    it("Comment Cleanup Scope: removes banners and keeps comments compact", () => {
      for (const file of files) {
        const content = source(file);
        expect(content).not.toMatch(/\/\/\s*[-─=]{3,}/);
        let blockLength = 0;
        let inlineRun = 0;
        for (const [index, line] of content.split("\n").entries()) {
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

    it("Preserved Invariants and Markers: keeps ordering invariants, lifecycle and @throws", () => {
      const registry = source(files[3]);
      expect(registry).toContain("insertion order");
      expect(registry).toContain("reverse (LIFO)");
      expect(registry).toContain("prompt-return");
      expect(registry).toMatch(/@throws \{Error\}/);

      const plugin = source(files[2]);
      expect(plugin).toContain("prompt-return");
      expect(plugin).toContain("deviceSourcesStarted");

      const metrics = source(files[0]);
      expect(metrics).toContain("bounded cardinality");
    });
  });
});
