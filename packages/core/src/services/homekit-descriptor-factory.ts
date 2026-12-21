/**
 * Build HAP accessories from the source-neutral `DeviceDescriptor` model, turning shared
 * capabilities into `hap-nodejs` services and characteristics.
 */

import type { Capability } from "@ts-ha/shared";
import { Accessory, Characteristic, Service, uuid } from "hap-nodejs";
import type { DeviceDescriptor } from "../device-sources/device-source.js";
import { detectCapabilities } from "./capability-detection.js";
import {
  applyBatteryState,
  applyContactState,
  applyLeakState,
  applyLightState,
  applyMotionState,
  applyThermoState,
  HAP_CATEGORY_LIGHTBULB,
  HAP_CATEGORY_OTHER,
  HAP_CATEGORY_SENSOR,
  HAP_CATEGORY_SWITCH,
  hapBrightnessToZ2m,
} from "./homekit-accessory-factory.js";

/** @see https://github.com/homebridge/HAP-NodeJS/blob/master/src/lib/Accessory.ts */
const HAP_CATEGORY_WINDOW_COVERING = 14;

/** HAP `PositionState` values (const enum in hap-nodejs, inlined for isolatedModules). */
const POSITION_STATE_DECREASING = 0;
const POSITION_STATE_INCREASING = 1;
const POSITION_STATE_STOPPED = 2;

/** Result of {@link createAccessoryFromDescriptor}. */
export interface CreatedAccessory {
  accessory: Accessory;
  /** Call whenever the descriptor's `state` changes. */
  updateState: (state: Record<string, unknown>) => void;
}

/**
 * Seed string fed into `uuid.generate()` for an accessory, frozen per source; exported so
 * the characterisation test can assert it without importing `hap-nodejs`.
 */
export function uuidSeedFor(
  descriptor: Pick<DeviceDescriptor, "source" | "id" | "qualifiedId">,
): string {
  switch (descriptor.source) {
    // Zigbee: the IEEE address (`descriptor.id`) is the frozen pairing seed.
    case "zigbee":
      return descriptor.id;
    // Shelly: `shelly:<registered name>` is the frozen pairing seed.
    case "shelly":
      return `shelly:${descriptor.id}`;
    // State toggle: `state:<state key>` is the frozen pairing seed.
    case "state":
      return `state:${descriptor.id}`;
    default:
      // No prior pairing to preserve (e.g. Nanoleaf); qualifiedId is stable and unique.
      return descriptor.qualifiedId;
  }
}

/** Finds the first capability (top-level or nested) whose `kind` is one of `kinds`. */
function findByKind(capabilities: Capability[], kinds: string[]): Capability | undefined {
  for (const cap of capabilities) {
    if (kinds.includes(cap.kind)) return cap;
    if (cap.features) {
      const nested = findByKind(cap.features, kinds);
      if (nested) return nested;
    }
  }
  return undefined;
}

/**
 * Property name for a device's on/off capability; defaults to Zigbee2MQTT's `"state"`
 * convention when the capability declares no property.
 */
function onOffProperty(capabilities: Capability[]): string {
  const cap = findByKind(capabilities, ["light", "switch", "outlet"]);
  return cap?.property ?? "state";
}

function readOnOff(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === "ON") return true;
  if (value === "OFF") return false;
  return undefined;
}

/** Encodes a boolean for the wire, honouring Zigbee2MQTT's `"ON"`/`"OFF"` string convention for `"state"`. */
function writeOnOff(property: string, value: boolean): Record<string, unknown> {
  return { [property]: property === "state" ? (value ? "ON" : "OFF") : value };
}

function applyOnOffState(service: Service, property: string, state: Record<string, unknown>): void {
  const value = readOnOff(state[property]);
  if (value !== undefined) {
    service.getCharacteristic(Characteristic.On).updateValue(value);
  }
}

/**
 * Create a HAP Accessory for the descriptor, or `null` when none is supported.
 * `explicitUuid` (persisted catalog UUID) overrides `uuidSeedFor()` to keep first-bridged identity.
 */
export function createAccessoryFromDescriptor(
  descriptor: DeviceDescriptor,
  onSet: (properties: Record<string, unknown>) => void,
  onWarn?: (message: string, context: Record<string, unknown>) => void,
  explicitUuid?: string,
): CreatedAccessory | null {
  const caps = detectCapabilities(descriptor.capabilities);
  const accessoryUuid = explicitUuid ?? uuid.generate(uuidSeedFor(descriptor));
  const { displayName } = descriptor;

  let category: number = HAP_CATEGORY_OTHER;
  let accessory: Accessory;
  let updateState: (state: Record<string, unknown>) => void;

  if (caps.isLight) {
    category = HAP_CATEGORY_LIGHTBULB;
    accessory = new Accessory(displayName, accessoryUuid);
    accessory.category = category;

    const lightService = accessory.addService(Service.Lightbulb);
    const onOff = onOffProperty(descriptor.capabilities);

    if (caps.hasColorTemp) lightService.addOptionalCharacteristic(Characteristic.ColorTemperature);
    if (caps.hasColorXY || caps.hasColorHS) {
      lightService.addOptionalCharacteristic(Characteristic.Hue);
      lightService.addOptionalCharacteristic(Characteristic.Saturation);
    }

    lightService.getCharacteristic(Characteristic.On).onSet((value) => {
      onSet(writeOnOff(onOff, Boolean(value)));
    });

    if (caps.hasBrightness) {
      lightService.getCharacteristic(Characteristic.Brightness).onSet((value) => {
        onSet({ brightness: hapBrightnessToZ2m(value as number) });
      });
    }

    if (caps.hasColorTemp) {
      lightService.getCharacteristic(Characteristic.ColorTemperature).onSet((value) => {
        onSet({ color_temp: value as number });
      });
    }

    if (caps.hasColorXY || caps.hasColorHS) {
      let pendingHue: number | null = null;
      let pendingTimer: ReturnType<typeof setTimeout> | null = null;

      const flushColor = (hue: number, saturation: number) => {
        onSet({ color: { hue, saturation } });
        pendingHue = null;
        pendingTimer = null;
      };

      lightService.getCharacteristic(Characteristic.Hue).onSet((value) => {
        pendingHue = value as number;
        if (pendingTimer) clearTimeout(pendingTimer);
        pendingTimer = setTimeout(() => {
          const hue = pendingHue;
          if (hue === null) return;
          const sat =
            (lightService.getCharacteristic(Characteristic.Saturation).value as number) ?? 100;
          flushColor(hue, sat);
        }, 50);
      });

      lightService.getCharacteristic(Characteristic.Saturation).onSet((value) => {
        if (pendingTimer) clearTimeout(pendingTimer);
        const hue =
          pendingHue ?? (lightService.getCharacteristic(Characteristic.Hue).value as number) ?? 0;
        flushColor(hue, value as number);
      });
    }

    const hasColor = caps.hasColorXY || caps.hasColorHS;
    updateState = (state) => {
      applyLightState(lightService, state, caps.hasColorTemp, hasColor);
      if (caps.hasBattery) {
        const bat = accessory.getService(Service.Battery);
        if (bat) applyBatteryState(bat, state);
      }
    };
  } else if (caps.hasOccupancy) {
    category = HAP_CATEGORY_SENSOR;
    accessory = new Accessory(displayName, accessoryUuid);
    accessory.category = category;
    const motionService = accessory.addService(Service.MotionSensor);
    updateState = (state) => {
      applyMotionState(motionService, state);
      if (caps.hasBattery) {
        const bat = accessory.getService(Service.Battery);
        if (bat) applyBatteryState(bat, state);
      }
    };
  } else if (caps.hasContact) {
    category = HAP_CATEGORY_SENSOR;
    accessory = new Accessory(displayName, accessoryUuid);
    accessory.category = category;
    const contactService = accessory.addService(Service.ContactSensor);
    updateState = (state) => {
      applyContactState(contactService, state);
      if (caps.hasBattery) {
        const bat = accessory.getService(Service.Battery);
        if (bat) applyBatteryState(bat, state);
      }
    };
  } else if (caps.hasWaterLeak) {
    category = HAP_CATEGORY_SENSOR;
    accessory = new Accessory(displayName, accessoryUuid);
    accessory.category = category;
    const leakService = accessory.addService(Service.LeakSensor);
    updateState = (state) => {
      applyLeakState(leakService, state);
      if (caps.hasBattery) {
        const bat = accessory.getService(Service.Battery);
        if (bat) applyBatteryState(bat, state);
      }
    };
  } else if (caps.hasTemperature || caps.hasHumidity) {
    category = HAP_CATEGORY_SENSOR;
    accessory = new Accessory(displayName, accessoryUuid);
    accessory.category = category;
    const tempService = caps.hasTemperature
      ? accessory.addService(Service.TemperatureSensor)
      : null;
    const humidService = caps.hasHumidity ? accessory.addService(Service.HumiditySensor) : null;
    updateState = (state) => {
      applyThermoState(tempService, humidService, state);
      if (caps.hasBattery) {
        const bat = accessory.getService(Service.Battery);
        if (bat) applyBatteryState(bat, state);
      }
    };
  } else if (caps.hasPosition) {
    category = HAP_CATEGORY_WINDOW_COVERING;
    accessory = new Accessory(displayName, accessoryUuid);
    accessory.category = category;
    const coverService = accessory.addService(Service.WindowCovering);

    // Seed position 0 and stopped so iOS's first read isn't undefined or coerced to 0.
    coverService.getCharacteristic(Characteristic.CurrentPosition).updateValue(0);
    coverService.getCharacteristic(Characteristic.TargetPosition).updateValue(0);
    coverService
      .getCharacteristic(Characteristic.PositionState)
      .updateValue(POSITION_STATE_STOPPED);

    coverService.getCharacteristic(Characteristic.TargetPosition).onSet((value) => {
      onSet({ position: Number(value) });
    });

    updateState = (state) => {
      let position: number;
      if (typeof state.position === "number") {
        position = Math.min(100, Math.max(0, Math.round(state.position)));
      } else {
        position = 0;
        onWarn?.("Cover is uncalibrated (position is null); reporting position 0", {
          device: displayName,
        });
      }
      coverService.getCharacteristic(Characteristic.CurrentPosition).updateValue(position);

      let positionState: number;
      switch (state.state) {
        case "opening":
          positionState = POSITION_STATE_INCREASING;
          break;
        case "closing":
          positionState = POSITION_STATE_DECREASING;
          break;
        default:
          positionState = POSITION_STATE_STOPPED;
          break;
      }
      coverService.getCharacteristic(Characteristic.PositionState).updateValue(positionState);

      // Without a reported target, settle to current when idle; leave the last target while moving.
      if (positionState === POSITION_STATE_STOPPED) {
        coverService.getCharacteristic(Characteristic.TargetPosition).updateValue(position);
      }
    };
  } else if (caps.isSwitch) {
    category = HAP_CATEGORY_SWITCH;
    accessory = new Accessory(displayName, accessoryUuid);
    accessory.category = category;
    const isOutlet = findByKind(descriptor.capabilities, ["outlet"]) !== undefined;
    const switchService = accessory.addService(isOutlet ? Service.Outlet : Service.Switch);
    const onOff = onOffProperty(descriptor.capabilities);
    switchService.getCharacteristic(Characteristic.On).onSet((value) => {
      onSet(writeOnOff(onOff, Boolean(value)));
    });
    updateState = (state) => {
      applyOnOffState(switchService, onOff, state);
      if (caps.hasBattery) {
        const bat = accessory.getService(Service.Battery);
        if (bat) applyBatteryState(bat, state);
      }
    };
  } else {
    return null;
  }

  if (caps.hasBattery) {
    accessory.addService(Service.Battery);
  }

  const info = accessory.getService(Service.AccessoryInformation);
  if (info) {
    info.getCharacteristic(Characteristic.Manufacturer).updateValue(descriptor.source);
    info.getCharacteristic(Characteristic.SerialNumber).updateValue(descriptor.id);
  }

  return { accessory, updateState };
}
