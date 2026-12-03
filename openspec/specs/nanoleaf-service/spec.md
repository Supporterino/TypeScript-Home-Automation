# Nanoleaf Service

## Purpose

Controls Nanoleaf devices (Light Panels, Canvas, Shapes, Elements, Lines) over their local HTTP OpenAPI. Supports power control, brightness, color (hue/saturation, color temperature), effects, and device info queries.

## Requirements

### Requirement: Device Registration

`register(name, config)` MUST:
- Accept `NanoleafDeviceConfig`: `{ host: string; token: string; port?: number }`
- Normalize host: strip scheme, trailing slashes, default port 16021
- Construct base URL: `http://{host}:{port}/api/v1/{token}`
- Log device registration
- Because the token is part of the URL path, the system MUST rely on the shared HTTP client's log sanitization to mask token-like path segments so the token is not written to logs in plaintext (see `http-client` capability). The service MUST NOT log the full base URL (including token) at info level.

#### Scenario: Token is not leaked in logs

- **WHEN** a Nanoleaf request is made and the HTTP client logs the request
- **THEN** the token embedded in the URL path is masked in the log output

`registerMany(devices: Record<string, NanoleafDeviceConfig>)` MUST:
- Call `register()` for each entry

### Requirement: Response Validation

Before dereferencing fields of a parsed Nanoleaf response, the system MUST validate that the response body is a non-null object with the expected shape for the operation (e.g. a state query returns a `state` object with `on.value`, `brightness`, etc.). If the body is missing or malformed, the system MUST throw a descriptive `Error` (including the device name) rather than dereferencing `undefined` (which would throw an opaque `TypeError`).

#### Scenario: Malformed state response is rejected

- **WHEN** a Nanoleaf device returns a response lacking the expected `state`/`on` structure
- **THEN** the system throws a descriptive error naming the device rather than throwing an opaque `TypeError`

#### Scenario: toggle handles missing state safely

- **WHEN** `toggle()` reads a state response whose `on.value` is absent
- **THEN** the system throws a descriptive error instead of a `cannot read property 'value' of undefined` crash

### Requirement: Power Control

**`turnOn(name)`** — Set `on.value = true`

**`turnOff(name)`** — Set `on.value = false`

**`toggle(name)`** — Read current state, invert `on.value`

#### Scenario: Power commands set the on value

- **WHEN** `turnOn` or `turnOff` is called
- **THEN** `on.value` is set to true or false, and `toggle` reads the current
  state and inverts it

### Requirement: Brightness

**`setBrightness(name, value, duration?)`** — Set brightness 0–100. Optional duration (seconds) for smooth transition. Clamped to valid range with warning.

#### Scenario: Brightness is clamped and applied

- **WHEN** `setBrightness` is called
- **THEN** brightness is set within 0-100 with an optional transition
  duration, clamped with a warning when out of range

### Requirement: Color

**`setColor(name, hue, saturation)`** — Set hue (0–360) and saturation (0–100). Both clamped.

**`setColorTemp(name, value)`** — Set color temperature in Kelvin (1200–6500). Clamped.

#### Scenario: Colour values are clamped

- **WHEN** `setColor` or `setColorTemp` is called
- **THEN** hue 0-360 and saturation 0-100, or Kelvin 1200-6500, are clamped to
  their ranges and applied

### Requirement: State

**`setState(name, state: NanoleafStateSet)`** — Set arbitrary state properties via PUT `/state`.

**`getState(name)`** — Get full device state including power, brightness, hue, sat, ct, colorMode.

#### Scenario: Arbitrary state is set and read

- **WHEN** `setState` or `getState` is called
- **THEN** the properties are PUT to `/state`, and the state read returns
  power, brightness, hue, saturation, colour temperature, and colour mode

### Requirement: Effects

**`getEffects(name)`** — List available effect names. Returns `string[]`.

**`getCurrentEffect(name)`** — Get currently active effect name.

**`setEffect(name, effectName)`** — Activate an effect by name.

#### Scenario: Effects are listed and selected

- **WHEN** `getEffects`, `getCurrentEffect`, or `setEffect` is called
- **THEN** the effect names are listed, the active effect is read, or the
  named effect is activated through `/effects`

### Requirement: Device Info

**`getDeviceInfo(name)`** — Full device info (name, serialNo, manufacturer, model, firmware, effects list, panelLayout).

**`getPanelLayout(name)`** — Panel layout with positions and IDs of all panels.

**`identify(name)`** — Flash the panels for physical identification.

#### Scenario: Device information is exposed

- **WHEN** `getDeviceInfo`, `getPanelLayout`, or `identify` is called
- **THEN** the typed device info, panel layout, or identification flash is
  returned or performed

### Requirement: Communication

All requests use the Nanoleaf OpenAPI:
- **State changes**: `PUT /api/v1/{token}/state`
- **Effect selection**: `PUT /api/v1/{token}/effects`
- **Data queries**: `GET /api/v1/{token}/*`

The system MUST throw `Error` on non-OK responses with device name, path, and HTTP status.

#### Scenario: Requests use the OpenAPI paths

- **WHEN** the service calls the Nanoleaf OpenAPI
- **THEN** state changes use `PUT /state`, effect selection uses
  `PUT /effects`, and queries use `GET` on the path, with non-OK responses
  throwing an `Error` carrying the device, path, and status

### Requirement: Error Handling

- Unregistered device → throw: `Nanoleaf device "X" is not registered. Call nanoleaf.register("X", { host, token }) first.`
- HTTP failure → throw with device name, path, and status

#### Scenario: Unregistered devices fail descriptively

- **WHEN** an unregistered device is addressed
- **THEN** it throws the documented not-registered error naming the device

#### Scenario: HTTP failures carry the device and path

- **WHEN** an HTTP request fails
- **THEN** it throws an `Error` carrying the device name, path, and HTTP
  status

### Requirement: Types

The service uses typed interfaces from `src/types/nanoleaf.ts`:
- `NanoleafState` — on, brightness, hue, sat, ct, colorMode
- `NanoleafStateSet` — Partial state for updates (all fields optional with value/duration)
- `NanoleafDeviceInfo` — name, serialNo, manufacturer, model, firmware, effects, panelLayout, state
- `NanoleafPanelLayout` — numPanels, sideLength, positionData
- `NanoleafEffect` — name, animation type, palette, etc.
- `NanoleafColorMode` — "effect" | "ct" | "hs"

#### Scenario: Responses use the Nanoleaf types

- **WHEN** the service types its state, device info, panel layout, effects, and
  colour mode
- **THEN** it uses the `Nanoleaf*` interfaces from `src/types/nanoleaf.ts`

### Requirement: Device Inventory Read Access

The service MUST expose read access to its registered device inventory, so that
consumers can enumerate Nanoleaf devices without holding a reference to the
registration call site.

Enumeration MUST return each registered device's name and MUST NOT expose the
device's access token, either directly or through a constructed URL that embeds
it. Consumers that need to address a device do so by name through the service's
existing methods.

Enumeration MUST return an empty result rather than failing when no devices are
registered.

#### Scenario: Registered devices are enumerable

- **WHEN** two Nanoleaf devices have been registered and the inventory is read
- **THEN** both device names are returned

#### Scenario: Token is not exposed by enumeration

- **WHEN** the device inventory is read
- **THEN** no returned value contains the device's access token

#### Scenario: Empty inventory is not an error

- **WHEN** the inventory is read before any device has been registered
- **THEN** an empty result is returned and no error is raised

### Requirement: Reachability Reporting

The service MUST allow a consumer to determine whether a registered device is
currently reachable, without that determination throwing when the device is
offline.

A device that cannot be reached MUST be reported as unreachable. Determining one
device's reachability MUST NOT affect any other device.

#### Scenario: Offline device is reported, not thrown

- **WHEN** reachability is checked for a device that does not respond
- **THEN** the device is reported unreachable and no error propagates to the
  caller

#### Scenario: One offline device does not affect others

- **WHEN** reachability is checked across several devices and one is offline
- **THEN** the remaining devices are still reported accurately
