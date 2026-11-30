/**
 * Regression test for HomeKit accessory identity across an absence.
 *
 * An accessory that HomeKit has ever seen must come back with the same UUID and
 * therefore the same AID, so a device that drops out of an enumeration and returns
 * does not lose its room, scenes, and automations. Removing and re-adding an
 * accessory must not let hap-nodejs recycle its identifier, which is what its
 * default unused-id purge does on every `_assignIDs()` pass — publication and each
 * `/accessories` sync.
 *
 * Deliberately a separate file on the *real* `hap-nodejs`, because
 * `homekit-service.test.ts` installs a whole-module `mock.module("hap-nodejs")`
 * stub that leaks into other files. `publish()` is never called — it would start a
 * HAP server and mDNS — so identifier assignment is driven directly with a real
 * `IdentifierCache`, exactly as `publish()` does.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import type { AggregateDeviceSource } from "../src/device-sources/aggregate.js";
import type {
  DeviceChangeListener,
  DeviceDescriptor,
} from "../src/device-sources/device-source.js";
import { DeviceVisibility } from "../src/device-visibility.js";
import type { CreatedAccessory } from "../src/services/homekit-descriptor-factory.js";
import type { AccessorySink } from "../src/services/homekit-sources/accessory-source.js";
import type { DeviceCatalogSource as DeviceCatalogSourceClass } from "../src/services/homekit-sources/device-catalog-source.js";
import { StateManager } from "../src/state/state-manager.js";

type HapModule = typeof import("hap-nodejs");
type IdentifierCacheClass =
  typeof import("hap-nodejs/dist/lib/model/IdentifierCache").IdentifierCache;

const logger = pino({ level: "silent" });

/** A MAC address for the IdentifierCache; never the configured production bridge. */
const CACHE_USERNAME = "AA:BB:CC:DD:EE:01";

let hap: HapModule;
let IdentifierCache: IdentifierCacheClass;
let DeviceCatalogSource: typeof DeviceCatalogSourceClass;
let storageDir: string;

beforeAll(async () => {
  // The polyfill must load before hap-nodejs, which asserts on the crypto ciphers.
  // Cache-busted for the same reason as the module itself: another file mocks it.
  await import(`../src/services/homekit-crypto-polyfill.js?real=${Date.now()}`);
  // The query suffix gives this file its own registry entry, so another file's
  // `mock.module("hap-nodejs")` stub cannot replace the bridge and cache under test.
  hap = (await import(`hap-nodejs?real=${Date.now()}`)) as HapModule;
  IdentifierCache = (await import("hap-nodejs/dist/lib/model/IdentifierCache")).IdentifierCache;
  // A cache-busted binding, so the mocked `device-catalog-source.js` cannot
  // substitute the source class this test drives for real.
  DeviceCatalogSource = (
    await import(`../src/services/homekit-sources/device-catalog-source.js?real=${Date.now()}`)
  ).DeviceCatalogSource;

  // `IdentifierCache.save()` writes through HAPStorage, which must not touch a
  // real persist path from a test.
  storageDir = await mkdtemp(join(tmpdir(), "ts-ha-homekit-aid-"));
  hap.HAPStorage.setCustomStoragePath(storageDir);
});

afterAll(async () => {
  await rm(storageDir, { recursive: true, force: true });
});

function makeDescriptor(id: string): DeviceDescriptor {
  return {
    source: "shelly",
    id,
    qualifiedId: `shelly:${id}`,
    displayName: id,
    state: { on: true },
    capabilities: [
      {
        kind: "switch",
        property: "on",
        access: { readable: true, writable: true },
        valueType: "boolean",
      },
    ],
    reachable: true,
    observation: { mode: "push", observedAt: Date.now() },
    hidden: false,
  };
}

/**
 * The switch accessory the descriptor factory builds for this descriptor, on the
 * real hap-nodejs classes. Its UUID uses the frozen `shelly` seed from
 * `uuidSeedFor()` — identical for every rebuild of the same device, which is what
 * makes the re-added accessory the *same* accessory to HomeKit.
 */
function createSwitchAccessory(descriptor: DeviceDescriptor): CreatedAccessory {
  const accessory = new hap.Accessory(
    descriptor.displayName,
    hap.uuid.generate(`shelly:${descriptor.id}`),
  );
  const service = accessory.addService(hap.Service.Switch);
  return {
    accessory,
    updateState: (state) => {
      service.getCharacteristic(hap.Characteristic.On).updateValue(state.on === true);
    },
  };
}

/** A minimal fake `AggregateDeviceSource` with controllable changes and set changes. */
function makeFakeDevices(): AggregateDeviceSource & {
  setDevices: (d: DeviceDescriptor[]) => void;
  emit: (d: DeviceDescriptor) => void;
  emitSetChanged: () => void;
} {
  let live: DeviceDescriptor[] = [];
  const listeners = new Set<DeviceChangeListener>();
  const setChangedListeners = new Set<() => void>();
  const fake = {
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
    setDevices: (next: DeviceDescriptor[]) => {
      live = next;
    },
    emit: (descriptor: DeviceDescriptor) => {
      for (const listener of listeners) listener(descriptor);
    },
    emitSetChanged: () => {
      for (const listener of setChangedListeners) listener();
    },
  };
  return fake as unknown as AggregateDeviceSource & typeof fake;
}

/** The `AccessorySink` bridge side of `HomekitService`, minus its bookkeeping. */
function makeSink(bridge: InstanceType<HapModule["Bridge"]>): AccessorySink & {
  bridged: Map<string, CreatedAccessory>;
} {
  const bridged = new Map<string, CreatedAccessory>();
  return {
    bridged,
    add: (id, accessory) => {
      bridged.set(id, accessory);
      bridge.addBridgedAccessory(accessory.accessory);
    },
    remove: (id) => {
      const created = bridged.get(id);
      if (!created) return;
      bridge.removeBridgedAccessory(created.accessory);
      bridged.delete(id);
    },
  };
}

type Fixture = {
  subject: CreatedAccessory;
  bridge: InstanceType<HapModule["Bridge"]>;
  cache: InstanceType<IdentifierCacheClass>;
  devices: ReturnType<typeof makeFakeDevices>;
  visibility: DeviceVisibility;
  sink: ReturnType<typeof makeSink>;
  source: InstanceType<typeof DeviceCatalogSource>;
  /** The AID hap-nodejs assigned at the first `_assignIDs()` pass. */
  aidBefore: number;
};

/**
 * Bridges a plug beside a lamp, assigns IDs as `publish()` would, then hides the
 * plug — the one explicit removal path — while a controller sync assigns IDs again.
 *
 * The lamp stays bridged throughout: like any real bridge with more than one
 * accessory, it keeps the `|nextAID` counter in use, which is what makes a purged
 * plug mapping come back as a *different* AID rather than restarting the counter.
 *
 * @param purge whether to leave hap-nodejs' unused-id purge enabled.
 */
function bridgeAndRemoveSubject(purge: "disabled" | "enabled"): Fixture {
  const plug = makeDescriptor("plug");
  const lamp = makeDescriptor("lamp");
  const devices = makeFakeDevices();
  devices.setDevices([plug, lamp]);

  const stateManager = new StateManager(logger, { persist: false });
  const visibility = new DeviceVisibility(stateManager, logger);

  const bridge = new hap.Bridge("ts-ha-aid", hap.uuid.generate("ts-ha-aid"));
  if (purge === "disabled") bridge.disableUnusedIDPurge();
  const cache = new IdentifierCache(CACHE_USERNAME);
  // `publish()` hands its own cache to the bridge before the first `_assignIDs()`;
  // that is what makes the purge reachable at all.
  bridge._identifierCache = cache;

  const sink = makeSink(bridge);
  const source = new DeviceCatalogSource(devices, visibility, logger, createSwitchAccessory);
  source.start(sink);
  const subject = sink.bridged.get("shelly:plug");
  if (!subject) throw new Error("the plug was not bridged");

  // Publication: assign AIDs for the full accessory set.
  bridge._assignIDs(cache);
  const aidBefore = subject.accessory.aid;
  if (aidBefore === null) throw new Error("no AID assigned at publication");

  // The device disappears from the live enumeration, and is then explicitly hidden.
  devices.setDevices([lamp]);
  devices.emit(lamp);
  devices.emitSetChanged();
  visibility.hide("shelly:plug");
  if (sink.bridged.has("shelly:plug")) throw new Error("hiding did not unbridge the plug");

  // A controller sync while the accessory is absent — the pass that purges the
  // mappings of everything not in the current accessory set.
  bridge._assignIDs(cache);

  return { subject, bridge, cache, devices, visibility, sink, source, aidBefore };
}

describe("HomeKit accessory identity", () => {
  it("keeps the same UUID and AID when a device leaves the enumeration and returns", () => {
    const { subject, bridge, cache, devices, visibility, sink, source, aidBefore } =
      bridgeAndRemoveSubject("disabled");
    const uuidBefore = subject.accessory.UUID;

    // The device returns and is unhidden: the accessory is rebuilt from the same
    // descriptor, so its UUID is re-derived rather than persisted.
    devices.setDevices([makeDescriptor("plug")]);
    visibility.unhide("shelly:plug");
    const readded = sink.bridged.get("shelly:plug");
    if (!readded) throw new Error("the returning device was not re-bridged");

    bridge._assignIDs(cache);

    expect(readded.accessory.UUID).toBe(uuidBefore);
    expect(readded.accessory.aid).toBe(aidBefore);

    source.stop();
  });

  it("recycles the AID when unused-id purging is left enabled", () => {
    // Control: the same sequence with hap-nodejs' default purge proves the
    // assertion above is load-bearing — it fails unless the purge is disabled.
    const { subject, bridge, cache, devices, visibility, sink, source, aidBefore } =
      bridgeAndRemoveSubject("enabled");

    devices.setDevices([makeDescriptor("plug")]);
    visibility.unhide("shelly:plug");
    const readded = sink.bridged.get("shelly:plug");
    if (!readded) throw new Error("the returning device was not re-bridged");

    bridge._assignIDs(cache);

    // Same UUID, but the purged mapping forced a fresh — different — AID, which
    // is a new accessory as far as a HomeKit controller is concerned.
    expect(readded.accessory.UUID).toBe(subject.accessory.UUID);
    expect(readded.accessory.aid).not.toBe(aidBefore);

    source.stop();
  });
});
