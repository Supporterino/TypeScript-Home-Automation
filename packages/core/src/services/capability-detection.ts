/**
 * HomeKit capability detection expressed in the source-neutral capability vocabulary
 * (`packages/shared/src/capabilities.ts`), with no source-specific shape dependency.
 */
import type { Capability } from "@ts-ha/shared";

export interface DeviceCapabilities {
  /** Controllable on/off state and brightness → Lightbulb */
  isLight: boolean;
  hasBrightness: boolean;
  hasColorTemp: boolean;
  /** Exposes CIE xy color (`color.x` / `color.y`) */
  hasColorXY: boolean;
  /** Exposes hue/saturation color (`color.hue` / `color.saturation`) */
  hasColorHS: boolean;
  /** Switch or outlet (on/off only, no brightness) */
  isSwitch: boolean;
  hasOccupancy: boolean;
  hasContact: boolean;
  hasWaterLeak: boolean;
  hasTemperature: boolean;
  hasHumidity: boolean;
  hasBattery: boolean;
  /** Writable numeric position (0-100), e.g. a cover/blind */
  hasPosition: boolean;
}

/**
 * Detect HomeKit-relevant capabilities from a device capability schema, expressed
 * in the source-neutral vocabulary.
 */
export function detectCapabilities(capabilities: Capability[]): DeviceCapabilities {
  const caps: DeviceCapabilities = {
    isLight: false,
    hasBrightness: false,
    hasColorTemp: false,
    hasColorXY: false,
    hasColorHS: false,
    isSwitch: false,
    hasOccupancy: false,
    hasContact: false,
    hasWaterLeak: false,
    hasTemperature: false,
    hasHumidity: false,
    hasBattery: false,
    hasPosition: false,
  };

  for (const capability of capabilities) {
    switch (capability.kind) {
      case "light": {
        caps.isLight = true;
        for (const feature of capability.features ?? []) {
          const key = feature.property ?? feature.name;
          if (key === "brightness") caps.hasBrightness = true;
          if (key === "color_temp") caps.hasColorTemp = true;
          if (key === "color_xy") caps.hasColorXY = true;
          if (key === "color_hs") caps.hasColorHS = true;
        }
        break;
      }
      case "switch":
      case "outlet": {
        caps.isSwitch = true;
        break;
      }
      default: {
        const key = capability.property ?? capability.name;
        switch (key) {
          case "occupancy":
            caps.hasOccupancy = true;
            break;
          case "contact":
            caps.hasContact = true;
            break;
          case "water_leak":
            caps.hasWaterLeak = true;
            break;
          case "temperature":
            caps.hasTemperature = true;
            break;
          case "humidity":
            caps.hasHumidity = true;
            break;
          case "battery":
            caps.hasBattery = true;
            break;
          case "position":
            caps.hasPosition = true;
            break;
        }
      }
    }
  }

  return caps;
}
