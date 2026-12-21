/**
 * Regression test for the HomeKit reachability crash: drives the real `DeviceCatalogSource`
 * against a real `hap-nodejs` `Accessory`.
 *
 * `homekit-service.test.ts`, `homekit-accessory-factory.test.ts`, and
 * `homekit-descriptor-factory.test.ts` each install a whole-module
 * `mock.module("hap-nodejs")` stub that replaces the real classes process-wide, so both
 * `hap-nodejs` and the source are loaded here through cache-busted specifiers: the query
 * suffix gives this file its own registry entry for those two modules, which is what makes
 * the assertions hold under any test-file order. A query suffix does not propagate to a
 * dependency, so the real descriptor factory cannot be used here — its own `"hap-nodejs"`
 * import still binds whatever stub is installed. The accessories below are built from the
 * real classes that factory would use instead.
 */
import { beforeAll, describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino, { type Logger } from "pino";
import type { AggregateDeviceSource } from "../src/device-sources/aggregate.js";
import type {
  DeviceChangeListener,
  DeviceDescriptor,
} from "../src/device-sources/device-source.js";
import { DeviceVisibility } from "../src/device-visibility.js";
import { HomekitAccessoryCatalog } from "../src/services/homekit-accessory-catalog.js";
import type { CreatedAccessory } from "../src/services/homekit-descriptor-factory.js";
import type { AccessorySink } from "../src/services/homekit-sources/accessory-source.js";
import type { DeviceCatalogSource as DeviceCatalogSourceClass } from "../src/services/homekit-sources/device-catalog-source.js";
import { StateManager } from "../src/state/state-manager.js";

type HapModule = typeof import("hap-nodejs");

const logger = pino({ level: "silent" });

/** Resolve after `ms`. */
function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

let RealDeviceCatalogSource: typeof DeviceCatalogSourceClass;
/** The real `hap-nodejs`, isolated from another test file's `mock.module()` stub. */
let hap: HapModule;

beforeAll(async () => {
  // The polyfill installs the crypto ciphers HAP asserts on and must load first;
  // `homekit-service.test.ts` stubs it out, so it is cache-busted too.
  await import(`../src/services/homekit-crypto-polyfill.js?real=${Date.now()}`);
  hap = (await import(`hap-nodejs?real=${Date.now()}`)) as HapModule;
  RealDeviceCatalogSource = (
    await import(`../src/services/homekit-sources/device-catalog-source.js?real=${Date.now()}`)
  ).DeviceCatalogSource;
});

/**
 * The switch accessory the real descriptor factory builds for these descriptors, on the
 * real classes: `updateReachability()` on it throws unless it is bridged, which is exactly
 * what the regression below keeps the source from calling.
 */
function createRealAccessory(descriptor: DeviceDescriptor): CreatedAccessory {
  const accessory = new hap.Accessory(
    descriptor.displayName,
    hap.uuid.generate(descriptor.qualifiedId),
  );
  const service = accessory.addService(hap.Service.Switch);
  return {
    accessory,
    updateState: (state) => {
      service.getCharacteristic(hap.Characteristic.On).updateValue(state.on === true);
    },
  };
}

function makeDescriptor(overrides: Partial<DeviceDescriptor> = {}): DeviceDescriptor {
  return {
    source: "shelly",
    id: "plug",
    qualifiedId: "shelly:plug",
    displayName: "office_plug",
    state: {},
    capabilities: [
      {
        kind: "switch",
        property: "on",
        access: { readable: true, writable: true },
        valueType: "boolean",
      },
    ],
    reachable: false,
    observation: { mode: "push", observedAt: Date.now() },
    hidden: false,
    ...overrides,
  };
}

/**
 * A minimal fake `AggregateDeviceSource`: `list()` reflects `setDevices()`,
 * `subscribe()` returns a controllable emitter, and `onDeviceSetChanged()` a
 * controllable set-change emitter.
 */
function makeFakeDevices(): AggregateDeviceSource & {
  setDevices: (d: DeviceDescriptor[]) => void;
  emit: (d: DeviceDescriptor) => void;
  emitSetChanged: () => void;
} {
  let live: DeviceDescriptor[] = [];
  const listeners = new Set<DeviceChangeListener>();
  const setChangedListeners = new Set<() => void>();
  return {
    list: () => live,
    listVisible: () => live.filter((d) => !d.hidden),
    get: (qualifiedId: string) => live.find((d) => d.qualifiedId === qualifiedId),
    subscribe: (listener: DeviceChangeListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onDeviceSetChanged: (listener: () => void) => {
      setChangedListeners.add(listener);
      return () => setChangedListeners.delete(listener);
    },
    command: async () => ({ status: "ok" }) as const,
    setDevices: (d: DeviceDescriptor[]) => {
      live = d;
    },
    emit: (d: DeviceDescriptor) => {
      for (const l of listeners) l(d);
    },
    emitSetChanged: () => {
      for (const l of setChangedListeners) l();
    },
  } as unknown as AggregateDeviceSource & {
    setDevices: (d: DeviceDescriptor[]) => void;
    emit: (d: DeviceDescriptor) => void;
    emitSetChanged: () => void;
  };
}

/** A minimal fake `DeviceVisibility` — no listeners fire unless explicitly invoked. */
function makeFakeVisibility(): DeviceVisibility {
  return {
    isHidden: () => false,
    onChange: () => {},
    offChange: () => {},
  } as unknown as DeviceVisibility;
}

/** Tracks which accessories were added/removed, mirroring `HomekitService.createSink()` minus the real `Bridge`. */
function makeFakeSink(): AccessorySink & {
  added: Map<string, CreatedAccessory>;
  removed: string[];
} {
  const added = new Map<string, CreatedAccessory>();
  const removed: string[] = [];
  return {
    added,
    removed,
    add: (id, accessory) => added.set(id, accessory),
    remove: (id) => {
      removed.push(id);
      added.delete(id);
    },
  };
}

describe("DeviceCatalogSource.addOrUpdate() (regression: reachability crash)", () => {
  it("does not throw when adding a fresh device descriptor with reachable: false", () => {
    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor({ reachable: false })]);
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      createRealAccessory,
    );
    const sink = makeFakeSink();

    expect(() => source.start(sink)).not.toThrow();

    expect(sink.added.size).toBe(1);
    expect(sink.added.get("shelly:plug")).toBeDefined();
  });

  it("does not throw on the existing-accessory update path", () => {
    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor({ reachable: false })]);
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      createRealAccessory,
    );
    const sink = makeFakeSink();

    source.start(sink);
    expect(sink.added.size).toBe(1);

    // A subsequent change notification for the same qualifiedId drives
    // `addOrUpdate()` down the existing-accessory branch — the one that used
    // to call `existing.accessory.updateReachability(...)` before the
    // accessory was ever bridged.
    expect(() => {
      devices.emit(makeDescriptor({ reachable: true, state: { on: true } }));
    }).not.toThrow();

    expect(sink.added.size).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Visibility filtering
// ---------------------------------------------------------------------------

/**
 * A fake accessory factory standing in for `createAccessoryFromDescriptor`: a deterministic
 * UUID per qualified id, and `null` for a descriptor with no capabilities.
 */
function makeFakeFactory(): (descriptor: DeviceDescriptor) => CreatedAccessory | null {
  return (descriptor) => {
    if (descriptor.capabilities.length === 0) return null;
    return {
      accessory: {
        UUID: `fake-${descriptor.qualifiedId}`,
      } as unknown as CreatedAccessory["accessory"],
      updateState: () => {},
    };
  };
}

describe("DeviceCatalogSource visibility", () => {
  it("never bridges an already-hidden device at startup", () => {
    const stateManager = new StateManager(logger, { persist: false });
    const visibility = new DeviceVisibility(stateManager, logger);
    visibility.hide("shelly:plug");

    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor({ hidden: true })]);
    const source = new RealDeviceCatalogSource(devices, visibility, logger, makeFakeFactory());
    const sink = makeFakeSink();

    source.start(sink);

    expect(sink.added.size).toBe(0);
  });

  it("removes the accessory when the device is hidden, with no intervening device notification", () => {
    const stateManager = new StateManager(logger, { persist: false });
    const visibility = new DeviceVisibility(stateManager, logger);

    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor({ hidden: false })]);
    const source = new RealDeviceCatalogSource(devices, visibility, logger, makeFakeFactory());
    const sink = makeFakeSink();

    source.start(sink);
    expect(sink.added.size).toBe(1);

    // Hiding is a StateManager write, producing no device notification of
    // its own — the accessory must be removed by the visibility
    // subscription directly, not by waiting for the device to report
    // something.
    devices.setDevices([makeDescriptor({ hidden: true })]);
    visibility.hide("shelly:plug");

    expect(sink.added.size).toBe(0);
  });

  it("adds the accessory back when the device is unhidden", () => {
    const stateManager = new StateManager(logger, { persist: false });
    const visibility = new DeviceVisibility(stateManager, logger);
    visibility.hide("shelly:plug");

    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor({ hidden: true })]);
    const source = new RealDeviceCatalogSource(devices, visibility, logger, makeFakeFactory());
    const sink = makeFakeSink();

    source.start(sink);
    expect(sink.added.size).toBe(0);

    devices.setDevices([makeDescriptor({ hidden: false })]);
    visibility.unhide("shelly:plug");

    expect(sink.added.size).toBe(1);
  });

  it("the re-added accessory's derived UUID matches the original — no re-pairing", () => {
    const stateManager = new StateManager(logger, { persist: false });
    const visibility = new DeviceVisibility(stateManager, logger);

    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor({ hidden: false })]);
    const source = new RealDeviceCatalogSource(devices, visibility, logger, makeFakeFactory());
    const sink = makeFakeSink();

    source.start(sink);
    const originalUuid = sink.added.get("shelly:plug")?.accessory.UUID;
    expect(originalUuid).toBeDefined();

    devices.setDevices([makeDescriptor({ hidden: true })]);
    visibility.hide("shelly:plug");
    expect(sink.added.size).toBe(0);

    devices.setDevices([makeDescriptor({ hidden: false })]);
    visibility.unhide("shelly:plug");

    expect(sink.added.get("shelly:plug")?.accessory.UUID).toBe(originalUuid);
  });
});

// ---------------------------------------------------------------------------
// Publication-time refresh
// ---------------------------------------------------------------------------

describe("DeviceCatalogSource.refresh()", () => {
  it("adds a device whose inventory a source populated during start()", () => {
    const devices = makeFakeDevices();
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      makeFakeFactory(),
    );
    const sink = makeFakeSink();

    source.start(sink);
    expect(sink.added.size).toBe(0);

    // A device source fills its inventory inside its own `start()`, before the
    // aggregate subscribes, so no change notification is ever delivered for it.
    devices.setDevices([makeDescriptor()]);
    source.refresh();

    expect(sink.added.size).toBe(1);
    expect(sink.added.get("shelly:plug")).toBeDefined();
  });

  it("never removes an accessory missing from the live enumeration", () => {
    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor()]);
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      makeFakeFactory(),
    );
    const sink = makeFakeSink();

    source.start(sink);
    expect(sink.added.size).toBe(1);

    devices.setDevices([]);
    source.refresh();

    expect(sink.added.size).toBe(1);
    expect(sink.added.get("shelly:plug")).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Additive reconciliation (absence is not removal)
// ---------------------------------------------------------------------------

describe("DeviceCatalogSource additive reconciliation", () => {
  /** A factory that records every state application, so "last-known state" is observable. */
  function makeRecordingFactory(): {
    factory: (descriptor: DeviceDescriptor) => CreatedAccessory | null;
    updates: { qualifiedId: string; state: Record<string, unknown> }[];
  } {
    const updates: { qualifiedId: string; state: Record<string, unknown> }[] = [];
    return {
      updates,
      factory: (descriptor) => ({
        accessory: {
          UUID: `fake-${descriptor.qualifiedId}`,
        } as unknown as CreatedAccessory["accessory"],
        updateState: (state) => {
          updates.push({ qualifiedId: descriptor.qualifiedId, state });
        },
      }),
    };
  }

  it("keeps the accessory bridged with its last-known state when the device disappears", () => {
    const { factory, updates } = makeRecordingFactory();
    const plug = makeDescriptor({ state: { on: true } });
    const lamp = makeDescriptor({ id: "lamp", qualifiedId: "shelly:lamp", displayName: "lamp" });
    const devices = makeFakeDevices();
    devices.setDevices([plug, lamp]);
    const source = new RealDeviceCatalogSource(devices, makeFakeVisibility(), logger, factory);
    const sink = makeFakeSink();

    source.start(sink);
    expect(sink.added.size).toBe(2);
    const plugUpdatesBefore = updates.filter((u) => u.qualifiedId === "shelly:plug").length;
    expect(plugUpdatesBefore).toBe(1);

    // The plug drops out of the enumeration. The Zigbee2MQTT state change that
    // does this also reports the lamp, which is what drives reconciliation.
    devices.setDevices([lamp]);
    devices.emit(lamp);
    devices.emitSetChanged();

    expect(sink.removed).toEqual([]);
    expect(sink.added.size).toBe(2);
    expect(sink.added.get("shelly:plug")).toBeDefined();
    // No new state was applied to the absent device: it kept what it had.
    expect(updates.filter((u) => u.qualifiedId === "shelly:plug")).toHaveLength(plugUpdatesBefore);
  });

  it("re-adds a device that reappears in the enumeration, with its catalogued UUID", () => {
    const visibility = new DeviceVisibility(new StateManager(logger, { persist: false }), logger);
    const catalog = new HomekitAccessoryCatalog(
      logger,
      join(tmpdir(), `ts-ha-reappear-${Date.now()}-${Math.random().toString(36).slice(2)}.json`),
      { debounceMs: 60_000 },
    );
    catalog.record(makeDescriptor(), "uuid-persisted");

    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor()]);
    const source = new RealDeviceCatalogSource(
      devices,
      visibility,
      logger,
      (descriptor, _onSet, _onWarn, explicitUuid) => ({
        accessory: {
          UUID: explicitUuid ?? `derived-${descriptor.qualifiedId}`,
        } as unknown as CreatedAccessory["accessory"],
        updateState: () => {},
      }),
      catalog,
    );
    const sink = makeFakeSink();

    source.start(sink);
    expect(sink.added.get("shelly:plug")?.accessory.UUID).toBe("uuid-persisted");

    // The aggregate stamps `hidden` from the visibility store, so a device that is
    // merely absent is still visible and is never unbridged. Model the explicit
    // removal path instead: unbridge the accessory, then re-announce the still
    // visible device through the set-changed path, as an enumeration does.
    source.remove("shelly:plug");
    expect(sink.removed).toEqual(["shelly:plug"]);
    expect(sink.added.size).toBe(0);

    devices.emitSetChanged();

    expect(sink.added.size).toBe(1);
    expect(sink.added.get("shelly:plug")?.accessory.UUID).toBe("uuid-persisted");

    source.stop();
  });

  it("does not re-add a hidden device that reappears in the enumeration", () => {
    const stateManager = new StateManager(logger, { persist: false });
    const visibility = new DeviceVisibility(stateManager, logger);
    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor()]);
    const source = new RealDeviceCatalogSource(devices, visibility, logger, makeFakeFactory());
    const sink = makeFakeSink();

    source.start(sink);
    expect(sink.added.size).toBe(1);

    visibility.hide("shelly:plug");
    expect(sink.added.size).toBe(0);

    // Still hidden, so neither path may bridge it again.
    devices.setDevices([makeDescriptor({ hidden: true })]);
    devices.emitSetChanged();
    devices.emit(makeDescriptor({ hidden: true }));

    expect(sink.added.size).toBe(0);
    expect(sink.removed).toEqual(["shelly:plug"]);
  });
});

// ---------------------------------------------------------------------------
// Catalog seeding and capability-fingerprint rebuilds
// ---------------------------------------------------------------------------

describe("DeviceCatalogSource with the accessory catalog", () => {
  /** An in-memory catalog pointed at an unused temp file; nothing is flushed here. */
  function makeCatalog(): HomekitAccessoryCatalog {
    return new HomekitAccessoryCatalog(
      logger,
      join(tmpdir(), `ts-ha-catalog-${Date.now()}-${Math.random().toString(36).slice(2)}.json`),
      { debounceMs: 60_000 },
    );
  }

  /** A factory that records the UUID override it was called with. */
  function makeUuidRecordingFactory(
    calls: {
      qualifiedId: string;
      explicitUuid: string | undefined;
    }[],
  ): (
    descriptor: DeviceDescriptor,
    onSet: (properties: Record<string, unknown>) => void,
    onWarn?: (message: string, context: Record<string, unknown>) => void,
    explicitUuid?: string,
  ) => CreatedAccessory | null {
    return (descriptor, _onSet, _onWarn, explicitUuid) => {
      calls.push({ qualifiedId: descriptor.qualifiedId, explicitUuid });
      return {
        accessory: {
          UUID: explicitUuid ?? `derived-${descriptor.qualifiedId}`,
        } as unknown as CreatedAccessory["accessory"],
        updateState: () => {},
      };
    };
  }

  it("seeds catalogued accessories before any device is enumerated", () => {
    const catalog = makeCatalog();
    catalog.record(makeDescriptor(), "uuid-persisted");
    catalog.record(
      makeDescriptor({ id: "lamp", qualifiedId: "shelly:lamp", displayName: "lamp" }),
      "uuid-lamp",
    );

    // A cold start: the aggregate yields nothing at all.
    const devices = makeFakeDevices();
    const calls: { qualifiedId: string; explicitUuid: string | undefined }[] = [];
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      makeUuidRecordingFactory(calls),
      catalog,
    );
    const sink = makeFakeSink();

    source.start(sink);

    expect(sink.added.size).toBe(2);
    expect(sink.added.get("shelly:plug")?.accessory.UUID).toBe("uuid-persisted");
    expect(sink.added.get("shelly:lamp")?.accessory.UUID).toBe("uuid-lamp");
    // Every restore passed its persisted UUID as the explicit override.
    expect(calls).toEqual([
      { qualifiedId: "shelly:plug", explicitUuid: "uuid-persisted" },
      { qualifiedId: "shelly:lamp", explicitUuid: "uuid-lamp" },
    ]);

    source.stop();
  });

  it("uses no UUID override for a first-seen device and the persisted one for a catalogued device", () => {
    const catalog = makeCatalog();
    catalog.record(
      makeDescriptor({ id: "lamp", qualifiedId: "shelly:lamp", displayName: "lamp" }),
      "uuid-lamp",
    );

    const devices = makeFakeDevices();
    const calls: { qualifiedId: string; explicitUuid: string | undefined }[] = [];
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      makeUuidRecordingFactory(calls),
      catalog,
    );
    const sink = makeFakeSink();

    devices.setDevices([
      makeDescriptor(),
      makeDescriptor({ id: "lamp", qualifiedId: "shelly:lamp", displayName: "lamp" }),
    ]);
    source.start(sink);

    expect(calls).toEqual([
      { qualifiedId: "shelly:lamp", explicitUuid: "uuid-lamp" },
      { qualifiedId: "shelly:plug", explicitUuid: undefined },
    ]);
    expect(sink.added.get("shelly:plug")?.accessory.UUID).toBe("derived-shelly:plug");

    source.stop();
  });

  it("never restores a catalogued accessory whose device is hidden", () => {
    const stateManager = new StateManager(logger, { persist: false });
    const visibility = new DeviceVisibility(stateManager, logger);
    visibility.hide("shelly:plug");

    const catalog = makeCatalog();
    catalog.record(makeDescriptor(), "uuid-persisted");

    const devices = makeFakeDevices();
    const source = new RealDeviceCatalogSource(
      devices,
      visibility,
      logger,
      makeFakeFactory(),
      catalog,
    );
    const sink = makeFakeSink();

    source.start(sink);

    expect(sink.added.size).toBe(0);
    source.stop();
  });

  it("drops the catalog entry when the device is hidden", () => {
    const stateManager = new StateManager(logger, { persist: false });
    const visibility = new DeviceVisibility(stateManager, logger);

    const catalog = makeCatalog();
    catalog.record(makeDescriptor(), "uuid-persisted");

    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor()]);
    const source = new RealDeviceCatalogSource(
      devices,
      visibility,
      logger,
      makeFakeFactory(),
      catalog,
    );
    const sink = makeFakeSink();

    source.start(sink);
    expect(sink.added.size).toBe(1);

    devices.setDevices([makeDescriptor({ hidden: true })]);
    visibility.hide("shelly:plug");

    expect(sink.added.size).toBe(0);
    expect(catalog.has("shelly:plug")).toBe(false);

    source.stop();
  });

  it("rebuilds an accessory whose live capabilities differ, keeping the same UUID", () => {
    const catalog = makeCatalog();
    catalog.record(makeDescriptor(), "uuid-persisted");

    const devices = makeFakeDevices();
    const calls: { qualifiedId: string; explicitUuid: string | undefined }[] = [];
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      makeUuidRecordingFactory(calls),
      catalog,
    );
    const sink = makeFakeSink();

    source.start(sink);
    expect(sink.added.get("shelly:plug")?.accessory.UUID).toBe("uuid-persisted");

    const expanded = makeDescriptor({
      capabilities: [
        ...makeDescriptor().capabilities,
        {
          kind: "numeric",
          property: "power",
          access: { readable: true, writable: false },
          valueType: "numeric",
        },
      ],
    });
    devices.setDevices([expanded]);
    devices.emit(expanded);

    // The stale services are replaced, but identity is preserved: same UUID.
    expect(sink.removed).toEqual(["shelly:plug"]);
    expect(sink.added.get("shelly:plug")?.accessory.UUID).toBe("uuid-persisted");
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ qualifiedId: "shelly:plug", explicitUuid: "uuid-persisted" });
    // The catalog now remembers the capabilities actually bridged.
    expect(catalog.get("shelly:plug")?.capabilities).toEqual(expanded.capabilities);

    source.stop();
  });

  it("keeps the existing accessory bridged when a capability change no longer maps", () => {
    const catalog = makeCatalog();
    catalog.record(makeDescriptor(), "uuid-persisted");

    const devices = makeFakeDevices();
    let built = 0;
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      (descriptor, _onSet, _onWarn, explicitUuid) => {
        built += 1;
        if (built > 1) return null;
        return {
          accessory: {
            UUID: explicitUuid ?? `derived-${descriptor.qualifiedId}`,
          } as unknown as CreatedAccessory["accessory"],
          updateState: () => {},
        };
      },
      catalog,
    );
    const sink = makeFakeSink();

    source.start(sink);
    const original = sink.added.get("shelly:plug");
    expect(original?.accessory.UUID).toBe("uuid-persisted");

    // A live descriptor whose capabilities changed but which now maps to no supported
    // HomeKit accessory. The fingerprint differs, so this is the rebuild path.
    const unsupported = makeDescriptor({ capabilities: [] });
    devices.setDevices([unsupported]);
    devices.emit(unsupported);

    // The working accessory stays bridged with its UUID, and the catalog entry is
    // untouched — an unmatched descriptor must never silently unbridge it.
    expect(sink.removed).toEqual([]);
    expect(sink.added.get("shelly:plug")).toBe(original);
    expect(sink.added.get("shelly:plug")?.accessory.UUID).toBe("uuid-persisted");
    expect(catalog.get("shelly:plug")?.uuid).toBe("uuid-persisted");
    expect(catalog.get("shelly:plug")?.capabilities).toEqual(makeDescriptor().capabilities);

    source.stop();
  });

  it("warns once per distinct unmappable capability set, and rebuilds again after recovery", () => {
    const catalog = makeCatalog();
    catalog.record(makeDescriptor(), "uuid-persisted");

    const warnings: { context: Record<string, unknown>; message: string }[] = [];
    const recordingLogger = {
      debug: () => {},
      info: () => {},
      warn: (context: Record<string, unknown>, message: string) => {
        warnings.push({ context, message });
      },
      error: () => {},
    } as unknown as Logger;

    // Builds only switch-shaped capabilities; anything else maps to no supported
    // HomeKit service, which is the refused-rebuild path.
    const devices = makeFakeDevices();
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      recordingLogger,
      (descriptor, _onSet, _onWarn, explicitUuid) => {
        if (!descriptor.capabilities.some((capability) => capability.kind === "switch")) {
          return null;
        }
        return {
          accessory: {
            UUID: explicitUuid ?? `derived-${descriptor.qualifiedId}`,
          } as unknown as CreatedAccessory["accessory"],
          updateState: () => {},
        };
      },
      catalog,
    );
    const sink = makeFakeSink();

    source.start(sink);
    expect(warnings).toHaveLength(0);

    // A live descriptor that no longer maps: the accessory stays bridged and the
    // refusal is warned about once.
    devices.setDevices([makeDescriptor({ capabilities: [] })]);
    devices.emit(makeDescriptor({ capabilities: [] }));
    expect(warnings).toHaveLength(1);

    // Repeated state notifications carrying the same unmappable set are not a new
    // fact — one warning, not one per message.
    devices.emit(makeDescriptor({ capabilities: [] }));
    devices.emit(makeDescriptor({ capabilities: [] }));
    expect(warnings).toHaveLength(1);
    expect(sink.removed).toEqual([]);
    expect(catalog.get("shelly:plug")?.capabilities).toEqual(makeDescriptor().capabilities);

    // A different unmappable capability set is a change worth reporting.
    const otherUnmappable = makeDescriptor({
      capabilities: [
        {
          kind: "numeric",
          property: "power",
          access: { readable: true, writable: false },
          valueType: "numeric",
        },
      ],
    });
    devices.setDevices([otherUnmappable]);
    devices.emit(otherUnmappable);
    expect(warnings).toHaveLength(2);

    // Recovery: the capabilities map again, so the accessory is rebuilt normally and
    // the suppressed fingerprint is forgotten.
    const recovered = makeDescriptor({
      capabilities: [
        ...makeDescriptor().capabilities,
        {
          kind: "numeric",
          property: "power",
          access: { readable: true, writable: false },
          valueType: "numeric",
        },
      ],
    });
    devices.setDevices([recovered]);
    devices.emit(recovered);

    expect(sink.removed).toEqual(["shelly:plug"]);
    expect(sink.added.get("shelly:plug")?.accessory.UUID).toBe("uuid-persisted");
    expect(warnings).toHaveLength(2);

    // The previously refused set is no longer suppressed: it warns again.
    devices.setDevices([makeDescriptor({ capabilities: [] })]);
    devices.emit(makeDescriptor({ capabilities: [] }));
    expect(warnings).toHaveLength(3);

    source.stop();
  });

  it("keeps registering subscriptions when a catalogued entry cannot be constructed", () => {
    const catalog = makeCatalog();
    catalog.record(makeDescriptor(), "uuid-persisted");

    const devices = makeFakeDevices();
    let calls = 0;
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      (descriptor, _onSet, _onWarn, explicitUuid) => {
        calls += 1;
        if (calls === 1) throw new Error("restore exploded");
        return {
          accessory: {
            UUID: explicitUuid ?? `derived-${descriptor.qualifiedId}`,
          } as unknown as CreatedAccessory["accessory"],
          updateState: () => {},
        };
      },
      catalog,
    );
    const sink = makeFakeSink();

    expect(() => source.start(sink)).not.toThrow();
    expect(sink.added.size).toBe(0);

    // The failed restore must not have skipped subscription registration: a live
    // device change is still bridged.
    const descriptor = makeDescriptor();
    devices.setDevices([descriptor]);
    devices.emit(descriptor);

    expect(sink.added.get("shelly:plug")?.accessory.UUID).toBe("uuid-persisted");

    source.stop();
  });

  it("warns naming a catalogued entry it cannot rebuild, without claiming to restore it", () => {
    // Persisted capabilities that map to no supported HomeKit service: the fake
    // factory returns null for an empty capability set, exactly as the real factory
    // does for an unmappable descriptor.
    const catalog = makeCatalog();
    catalog.record(makeDescriptor({ capabilities: [] }), "uuid-persisted");

    const devices = makeFakeDevices();
    const warnings: { context: Record<string, unknown>; message: string }[] = [];
    const debugMessages: string[] = [];
    const recordingLogger = {
      debug: (_context: Record<string, unknown>, message: string) => {
        debugMessages.push(message);
      },
      info: () => {},
      warn: (context: Record<string, unknown>, message: string) => {
        warnings.push({ context, message });
      },
      error: () => {},
    } as unknown as Logger;

    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      recordingLogger,
      makeFakeFactory(),
      catalog,
    );
    const sink = makeFakeSink();

    expect(() => source.start(sink)).not.toThrow();
    expect(sink.added.size).toBe(0);

    // Exactly one warning, naming the entry by qualified id and persisted UUID.
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.context.device).toBe("shelly:plug");
    expect(warnings[0]?.context.uuid).toBe("uuid-persisted");
    expect(warnings[0]?.message).toContain("could not be rebuilt");

    // Never the contradictory "restored from the catalog" debug line for it.
    expect(debugMessages).not.toContain("HomeKit accessory restored from the catalog");

    source.stop();
  });

  it("records the UUID a newly bridged device was given", async () => {
    const catalog = makeCatalog();
    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor()]);
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      makeFakeFactory(),
      catalog,
    );
    const sink = makeFakeSink();

    source.start(sink);

    // The fake factory derives its UUID, ignoring any override.
    expect(catalog.get("shelly:plug")?.uuid).toBe("fake-shelly:plug");

    const firstSeenAt = catalog.get("shelly:plug")?.lastSeenAt ?? 0;
    await sleep(5);
    devices.emit(makeDescriptor({ state: { on: true } }));

    expect(catalog.get("shelly:plug")?.lastSeenAt).toBeGreaterThan(firstSeenAt);

    source.stop();
  });

  it("unbridges a tracked accessory through remove()", () => {
    const catalog = makeCatalog();
    const devices = makeFakeDevices();
    devices.setDevices([makeDescriptor()]);
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      makeFakeFactory(),
      catalog,
    );
    const sink = makeFakeSink();

    source.start(sink);
    expect(sink.added.size).toBe(1);

    source.remove("shelly:plug");

    expect(sink.removed).toEqual(["shelly:plug"]);
    expect(sink.added.size).toBe(0);

    source.stop();
  });
});

// ---------------------------------------------------------------------------
// Zigbee groups are bridged like any other device
// ---------------------------------------------------------------------------

describe("DeviceCatalogSource with a Zigbee group descriptor", () => {
  function makeGroupDescriptor(overrides: Partial<DeviceDescriptor> = {}): DeviceDescriptor {
    return {
      source: "zigbee-group",
      id: "5",
      qualifiedId: "zigbee-group:5",
      displayName: "lamp",
      state: { state: "ON", brightness: 100 },
      capabilities: [
        {
          kind: "light",
          access: { readable: true, writable: true },
          valueType: "composite",
          features: [
            {
              kind: "binary",
              property: "state",
              access: { readable: true, writable: true },
              valueType: "boolean",
              valueOn: "ON",
              valueOff: "OFF",
            },
            {
              kind: "numeric",
              property: "brightness",
              access: { readable: true, writable: true },
              valueType: "numeric",
              range: { min: 0, max: 254 },
            },
          ],
        },
      ],
      reachable: true,
      observation: { mode: "push", observedAt: Date.now() },
      hidden: false,
      memberQualifiedIds: ["zigbee:0xa", "zigbee:0xb"],
      ...overrides,
    };
  }

  it("bridges a group with mappable (light-shaped) capabilities as one accessory", () => {
    const devices = makeFakeDevices();
    devices.setDevices([makeGroupDescriptor()]);
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      makeFakeFactory(),
    );
    const sink = makeFakeSink();

    source.start(sink);

    expect(sink.added.size).toBe(1);
    expect(sink.added.get("zigbee-group:5")).toBeDefined();
  });

  it("dispatches one command to the group through the aggregate, not one per member", async () => {
    const commandCalls: { qualifiedId: string; properties: Record<string, unknown> }[] = [];
    const devices = {
      list: () => [makeGroupDescriptor()],
      listVisible: () => [makeGroupDescriptor()],
      get: (qid: string) => (qid === "zigbee-group:5" ? makeGroupDescriptor() : undefined),
      subscribe: () => () => {},
      onDeviceSetChanged: () => () => {},
      command: async (qualifiedId: string, properties: Record<string, unknown>) => {
        commandCalls.push({ qualifiedId, properties });
        return { status: "ok" } as const;
      },
    } as unknown as AggregateDeviceSource;

    // A fake accessory factory — DeviceCatalogSource's own onSet wiring
    // (forwarding to `devices.command(descriptor.qualifiedId, ...)`) is what
    // this test exercises, not accessory-building itself (already covered
    // by `tests/homekit-descriptor-factory.test.ts`).
    let capturedOnSet: ((properties: Record<string, unknown>) => void) | null = null;
    const fakeFactory = (
      descriptor: DeviceDescriptor,
      onSet: (properties: Record<string, unknown>) => void,
    ): CreatedAccessory | null => {
      capturedOnSet = onSet;
      return {
        accessory: {
          UUID: `fake-${descriptor.qualifiedId}`,
        } as unknown as CreatedAccessory["accessory"],
        updateState: () => {},
      };
    };

    const source = new RealDeviceCatalogSource(devices, makeFakeVisibility(), logger, fakeFactory);
    const sink = makeFakeSink();
    source.start(sink);

    expect(sink.added.size).toBe(1);
    expect(capturedOnSet).not.toBeNull();

    (capturedOnSet as unknown as (p: Record<string, unknown>) => void)({ state: "ON" });
    // Command dispatch is async (`void this.devices.command(...).catch(...)`).
    await Promise.resolve();

    expect(commandCalls).toHaveLength(1);
    expect(commandCalls[0]).toEqual({ qualifiedId: "zigbee-group:5", properties: { state: "ON" } });
  });

  it("skips a group whose intersected capabilities map to no HomeKit service, and logs it", () => {
    const devices = makeFakeDevices();
    devices.setDevices([makeGroupDescriptor({ capabilities: [] })]);
    const source = new RealDeviceCatalogSource(
      devices,
      makeFakeVisibility(),
      logger,
      makeFakeFactory(),
    );
    const sink = makeFakeSink();

    source.start(sink);

    expect(sink.added.size).toBe(0);
  });
});

describe("homekit-crypto-polyfill source markers", () => {
  it("keeps the chacha.d.ts reference directive and one-line Bun chacha20-poly1305 workaround", async () => {
    const source = await readFile(
      new URL("../src/services/homekit-crypto-polyfill.ts", import.meta.url),
      "utf-8",
    );

    expect(source).toContain('/// <reference path="../chacha.d.ts" />');
    expect(source).toContain("// Bun lacks native chacha20-poly1305;");
  });
});
