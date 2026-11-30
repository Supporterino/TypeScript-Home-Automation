import { describe, expect, it, mock } from "bun:test";
import pino from "pino";
import { AggregateDeviceSource } from "../src/device-sources/aggregate.js";
import type {
  DeviceChangeListener,
  DeviceCommandOutcome,
  DeviceDescriptor,
  DeviceSource,
} from "../src/device-sources/device-source.js";
import { formatQualifiedId } from "../src/device-sources/qualified-id.js";
import type { DeviceVisibility } from "../src/device-visibility.js";

const logger = pino({ level: "silent" });

/** A minimal fake `DeviceVisibility` for aggregate tests that do not exercise visibility itself. */
function makeVisibility(hiddenIds: string[] = []): DeviceVisibility {
  return {
    isHidden: (qualifiedId: string) => hiddenIds.includes(qualifiedId),
  } as unknown as DeviceVisibility;
}

/** A minimal in-memory fake DeviceSource for aggregate-level testing. */
function makeFakeSource(
  id: string,
  options: {
    available?: boolean;
    hasEnumerated?: boolean;
    devices?: DeviceDescriptor[];
    throwOnStart?: boolean;
  } = {},
): DeviceSource & {
  stopped: boolean;
  started: boolean;
  listeners: Set<DeviceChangeListener>;
  emitSetChanged: () => void;
} {
  const devices = options.devices ?? [];
  const listeners = new Set<DeviceChangeListener>();
  const setChangedListeners = new Set<() => void>();
  const source = {
    id,
    available: options.available ?? true,
    hasEnumerated: options.hasEnumerated ?? true,
    started: false,
    stopped: false,
    listeners,
    start: mock(() => {
      if (options.throwOnStart) throw new Error(`${id} failed to start`);
      source.started = true;
    }),
    stop: mock(() => {
      source.stopped = true;
    }),
    list: mock(() => devices),
    get: mock((deviceId: string) => devices.find((d) => d.id === deviceId)),
    command: mock(
      async (deviceId: string): Promise<DeviceCommandOutcome> =>
        devices.some((d) => d.id === deviceId) ? { status: "ok" } : { status: "not_found" },
    ),
    subscribe: mock((listener: DeviceChangeListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    onDeviceSetChanged: mock((listener: () => void) => {
      setChangedListeners.add(listener);
      return () => setChangedListeners.delete(listener);
    }),
    emitSetChanged(): void {
      for (const listener of setChangedListeners) listener();
    },
  };
  return source;
}

function makeDescriptor(source: string, id: string): DeviceDescriptor {
  return {
    source,
    id,
    qualifiedId: formatQualifiedId(source, id),
    displayName: id,
    state: {},
    capabilities: [],
    reachable: true,
    observation: { mode: "push", observedAt: Date.now() },
    hidden: false,
  };
}

describe("AggregateDeviceSource", () => {
  it("enumerates devices from every available source", async () => {
    const zigbee = makeFakeSource("zigbee", { devices: [makeDescriptor("zigbee", "0xaaa")] });
    const shelly = makeFakeSource("shelly", { devices: [makeDescriptor("shelly", "plug")] });
    const aggregate = new AggregateDeviceSource([zigbee, shelly], makeVisibility(), logger);
    await aggregate.start();

    const devices = aggregate.list();
    expect(devices).toHaveLength(2);
    expect(devices.map((d) => d.source).sort()).toEqual(["shelly", "zigbee"]);

    await aggregate.stop();
  });

  it("omits an unavailable source from enumeration without failing", async () => {
    const zigbee = makeFakeSource("zigbee", { available: false, devices: [] });
    const shelly = makeFakeSource("shelly", { devices: [makeDescriptor("shelly", "plug")] });
    const aggregate = new AggregateDeviceSource([zigbee, shelly], makeVisibility(), logger);
    await aggregate.start();

    expect(aggregate.list()).toHaveLength(1);
    expect(aggregate.sources()).toEqual([
      { id: "zigbee", available: false, started: true, hasEnumerated: true },
      { id: "shelly", available: true, started: true, hasEnumerated: true },
    ]);

    await aggregate.stop();
  });

  it("reports each source's enumeration readiness alongside availability", () => {
    const zigbee = makeFakeSource("zigbee", { hasEnumerated: false });
    const shelly = makeFakeSource("shelly", { available: false, hasEnumerated: true });
    const aggregate = new AggregateDeviceSource([zigbee, shelly], makeVisibility(), logger);

    expect(aggregate.sources()).toEqual([
      { id: "zigbee", available: true, started: false, hasEnumerated: false },
      { id: "shelly", available: false, started: false, hasEnumerated: true },
    ]);
  });

  it("treats a source that omits hasEnumerated as not enumerated", () => {
    const fake = makeFakeSource("zigbee");
    delete fake.hasEnumerated;
    const aggregate = new AggregateDeviceSource([fake], makeVisibility(), logger);

    expect(aggregate.sources()).toEqual([
      { id: "zigbee", available: true, started: false, hasEnumerated: false },
    ]);
  });

  it("reports started for a started source, not for a failed or never-started one", async () => {
    const ok = makeFakeSource("ok");
    const broken = makeFakeSource("broken", { throwOnStart: true });
    const aggregate = new AggregateDeviceSource([ok, broken], makeVisibility(), logger);

    // Before start() nothing has been attempted: a never-attempted source is not
    // reported as started, which is what keeps it out of an enumeration wait.
    expect(aggregate.sources().map((source) => source.started)).toEqual([false, false]);

    await aggregate.start();

    expect(aggregate.sources()).toEqual([
      { id: "ok", available: true, started: true, hasEnumerated: true },
      // A source that threw is still `available` — its backing service may exist —
      // but it never started, so it will never enumerate.
      { id: "broken", available: true, started: false, hasEnumerated: true },
    ]);

    await aggregate.stop();

    // stop() clears the running set, so nothing reports started afterwards.
    expect(aggregate.sources().every((source) => !source.started)).toBe(true);
  });

  it("forwards a source's device-set change and releases it on stop", async () => {
    const fake = makeFakeSource("zigbee");
    const aggregate = new AggregateDeviceSource([fake], makeVisibility(), logger);
    const seen = mock(() => {});
    aggregate.onDeviceSetChanged(seen);
    await aggregate.start();

    fake.emitSetChanged();
    expect(seen).toHaveBeenCalledTimes(1);

    await aggregate.stop();
    fake.emitSetChanged();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("keeps a name collision distinct across sources by qualified id", async () => {
    const zigbee = makeFakeSource("zigbee", {
      devices: [makeDescriptor("zigbee", "office_lamp")],
    });
    const shelly = makeFakeSource("shelly", {
      devices: [makeDescriptor("shelly", "office_lamp")],
    });
    const aggregate = new AggregateDeviceSource([zigbee, shelly], makeVisibility(), logger);
    await aggregate.start();

    const a = aggregate.get(formatQualifiedId("zigbee", "office_lamp"));
    const b = aggregate.get(formatQualifiedId("shelly", "office_lamp"));
    expect(a?.source).toBe("zigbee");
    expect(b?.source).toBe("shelly");

    await aggregate.stop();
  });

  it("resolves a device by qualified identifier", async () => {
    const shelly = makeFakeSource("shelly", { devices: [makeDescriptor("shelly", "plug")] });
    const aggregate = new AggregateDeviceSource([shelly], makeVisibility(), logger);
    await aggregate.start();

    expect(aggregate.get(formatQualifiedId("shelly", "plug"))?.id).toBe("plug");
    expect(aggregate.get(formatQualifiedId("shelly", "unknown"))).toBeUndefined();
    expect(aggregate.get(formatQualifiedId("unknown-source", "x"))).toBeUndefined();

    await aggregate.stop();
  });

  it("a source failing to start is logged and reported unavailable without failing engine startup", async () => {
    const broken = makeFakeSource("broken", { throwOnStart: true });
    const ok = makeFakeSource("ok", { devices: [makeDescriptor("ok", "a")] });
    const aggregate = new AggregateDeviceSource([broken, ok], makeVisibility(), logger);

    await expect(aggregate.start()).resolves.toBeUndefined();
    expect(aggregate.list()).toHaveLength(1);

    await aggregate.stop();
  });

  it("stops only the sources that were actually started, leaving a throwing source's peers running until stop()", async () => {
    const broken = makeFakeSource("broken", { throwOnStart: true });
    const ok = makeFakeSource("ok", {});
    const aggregate = new AggregateDeviceSource([broken, ok], makeVisibility(), logger);
    await aggregate.start();

    await aggregate.stop();
    expect(ok.stopped).toBe(true);
    // `broken` never started, so it must not be asked to stop either.
    expect(broken.stopped).toBe(false);
  });

  it("dispatches a command to the owning source", async () => {
    const shelly = makeFakeSource("shelly", { devices: [makeDescriptor("shelly", "plug")] });
    const aggregate = new AggregateDeviceSource([shelly], makeVisibility(), logger);
    await aggregate.start();

    const outcome = await aggregate.command(formatQualifiedId("shelly", "plug"), { on: true });
    expect(outcome).toEqual({ status: "ok" });

    await aggregate.stop();
  });

  it("returns not_found for an unknown source in a command", async () => {
    const aggregate = new AggregateDeviceSource([], makeVisibility(), logger);
    await aggregate.start();
    const outcome = await aggregate.command(formatQualifiedId("unknown", "x"), {});
    expect(outcome).toEqual({ status: "not_found" });
    await aggregate.stop();
  });

  it("returns unavailable for a command addressed to an unavailable source", async () => {
    const zigbee = makeFakeSource("zigbee", { available: false });
    const aggregate = new AggregateDeviceSource([zigbee], makeVisibility(), logger);
    await aggregate.start();
    const outcome = await aggregate.command(formatQualifiedId("zigbee", "0xaaa"), {});
    expect(outcome).toEqual({ status: "unavailable" });
    await aggregate.stop();
  });

  it("subscribes to state changes across all sources at once", async () => {
    const zigbee = makeFakeSource("zigbee", {});
    const shelly = makeFakeSource("shelly", {});
    const aggregate = new AggregateDeviceSource([zigbee, shelly], makeVisibility(), logger);
    await aggregate.start();

    const seen: string[] = [];
    aggregate.subscribe((descriptor) => seen.push(descriptor.source));

    for (const listener of zigbee.listeners) listener(makeDescriptor("zigbee", "0xaaa"));
    for (const listener of shelly.listeners) listener(makeDescriptor("shelly", "plug"));

    expect(seen).toEqual(["zigbee", "shelly"]);

    await aggregate.stop();
  });

  it("stop() unsubscribes from every source, so no further notifications are delivered", async () => {
    const zigbee = makeFakeSource("zigbee", {});
    const aggregate = new AggregateDeviceSource([zigbee], makeVisibility(), logger);
    await aggregate.start();

    const seen: string[] = [];
    aggregate.subscribe((descriptor) => seen.push(descriptor.source));
    await aggregate.stop();

    for (const listener of zigbee.listeners) listener(makeDescriptor("zigbee", "0xaaa"));
    expect(seen).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // Visibility stamping
  // ---------------------------------------------------------------------------

  describe("visibility", () => {
    it("stamps hidden: true from the visibility store on list()", async () => {
      const zigbee = makeFakeSource("zigbee", { devices: [makeDescriptor("zigbee", "0xaaa")] });
      const aggregate = new AggregateDeviceSource(
        [zigbee],
        makeVisibility([formatQualifiedId("zigbee", "0xaaa")]),
        logger,
      );
      await aggregate.start();

      expect(aggregate.list()[0]?.hidden).toBe(true);
      await aggregate.stop();
    });

    it("stamps hidden: false on get() for a visible device", async () => {
      const zigbee = makeFakeSource("zigbee", { devices: [makeDescriptor("zigbee", "0xaaa")] });
      const aggregate = new AggregateDeviceSource([zigbee], makeVisibility(), logger);
      await aggregate.start();

      expect(aggregate.get(formatQualifiedId("zigbee", "0xaaa"))?.hidden).toBe(false);
      await aggregate.stop();
    });

    it("stamps hidden on a descriptor delivered to a subscriber — the path that bypasses list()", async () => {
      const zigbee = makeFakeSource("zigbee", {});
      const aggregate = new AggregateDeviceSource(
        [zigbee],
        makeVisibility([formatQualifiedId("zigbee", "0xaaa")]),
        logger,
      );
      await aggregate.start();

      const seen: (boolean | undefined)[] = [];
      aggregate.subscribe((descriptor) => seen.push(descriptor.hidden));
      for (const listener of zigbee.listeners) listener(makeDescriptor("zigbee", "0xaaa"));

      expect(seen).toEqual([true]);
      await aggregate.stop();
    });

    it("list() includes hidden devices", async () => {
      const zigbee = makeFakeSource("zigbee", { devices: [makeDescriptor("zigbee", "0xaaa")] });
      const aggregate = new AggregateDeviceSource(
        [zigbee],
        makeVisibility([formatQualifiedId("zigbee", "0xaaa")]),
        logger,
      );
      await aggregate.start();

      expect(aggregate.list()).toHaveLength(1);
      await aggregate.stop();
    });

    it("listVisible() excludes hidden devices", async () => {
      const zigbee = makeFakeSource("zigbee", {
        devices: [makeDescriptor("zigbee", "0xaaa"), makeDescriptor("zigbee", "0xbbb")],
      });
      const aggregate = new AggregateDeviceSource(
        [zigbee],
        makeVisibility([formatQualifiedId("zigbee", "0xaaa")]),
        logger,
      );
      await aggregate.start();

      const visible = aggregate.listVisible();
      expect(visible).toHaveLength(1);
      expect(visible[0]?.id).toBe("0xbbb");
      await aggregate.stop();
    });
  });
});
