/**
 * Authored capability descriptions for Shelly devices (no published schema), using the
 * property names `ShellyDeviceSource` emits in `state`.
 */
import type { Capability } from "@ts-ha/shared";
import type { ShellyDeviceType } from "@ts-ha/shared/types/shelly";

/** Cumulative active energy (Wh) for metering devices only; non-metering omits it. */
const ENERGY_CAPABILITY: Capability = {
  kind: "numeric",
  property: "energy",
  access: { readable: true, writable: false },
  valueType: "numeric",
  unit: "Wh",
};

/** Capabilities for a switch or outlet: on/off plus read-only telemetry. */
function switchCapabilities(kind: "switch" | "outlet", metered: boolean): Capability[] {
  const capabilities: Capability[] = [
    {
      kind,
      property: "on",
      access: { readable: true, writable: true },
      valueType: "boolean",
      valueOn: true,
      valueOff: false,
    },
    {
      kind: "numeric",
      property: "power",
      access: { readable: true, writable: false },
      valueType: "numeric",
      unit: "W",
    },
    {
      kind: "numeric",
      property: "voltage",
      access: { readable: true, writable: false },
      valueType: "numeric",
      unit: "V",
    },
    {
      kind: "numeric",
      property: "current",
      access: { readable: true, writable: false },
      valueType: "numeric",
      unit: "A",
    },
  ];

  if (metered) {
    capabilities.push(ENERGY_CAPABILITY);
  }

  return capabilities;
}

/** Possible cover states, mirroring `ShellyCoverState`. */
const COVER_STATE_VALUES = ["open", "closed", "opening", "closing", "stopped", "calibrating"];

/** Cover transport commands (`Cover.Open`/`Close`/`Stop`) as a write-only enum. */
const COVER_TRANSPORT_VALUES = ["open", "close", "stop"];

/** Cover capabilities: position 0–100, write-only action, read-only state. */
const COVER_CAPABILITIES: Capability[] = [
  {
    kind: "numeric",
    property: "position",
    access: { readable: true, writable: true },
    valueType: "numeric",
    range: { min: 0, max: 100 },
  },
  {
    kind: "enum",
    property: "action",
    access: { readable: false, writable: true },
    valueType: "enum",
    permittedValues: COVER_TRANSPORT_VALUES,
  },
  {
    kind: "enum",
    property: "state",
    access: { readable: true, writable: false },
    valueType: "enum",
    permittedValues: COVER_STATE_VALUES,
  },
];

/** Capabilities for one Shelly channel; `metered` controls whether energy is declared. */
export function shellyCapabilitiesFor(
  type: ShellyDeviceType,
  options: { metered?: boolean } = {},
): Capability[] {
  if (type === "cover") return COVER_CAPABILITIES;
  return switchCapabilities(type === "outlet" ? "outlet" : "switch", options.metered ?? false);
}
