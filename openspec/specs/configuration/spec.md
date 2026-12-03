# Configuration

## Purpose

Configuration is loaded from environment variables and validated with Zod at startup. It defines all runtime parameters for the engine, MQTT broker, state persistence, device registry, HTTP server, and service passthrough.

## Requirements

### Requirement: Schema

The system MUST validate configuration against a Zod schema with these sections:

```ts
type Config = {
  mqtt: {
    host: string;        // default: "localhost"
    port: number;        // default: 1883
    username: string;    // default: ""
    password: string;    // default: ""
  };
  zigbee2mqttPrefix: string;  // default: "zigbee2mqtt"
  logLevel: LogLevel;         // default: "info"
  state: {
    persist: boolean;    // default: true
    filePath: string;    // default: "./state.json"
    flushIntervalMs: number;  // default: 1000 (0 = save on every mutation)
  };
  stateToggles: { stateKey: string; name: string }[];  // default: []
  automations: {
    recursive: boolean;  // default: false
  };
  deviceRegistry: {
    enabled: boolean;    // default: false
    persist: boolean;    // default: true
    filePath: string;    // default: "./device-registry.json"
  };
  deviceSources: {
    shellyPollMs: number;    // default: existing Shelly poll interval
    nanoleafPollMs: number;  // default: nanoleaf refresh interval
  };
  httpServer: {
    port: number;        // default: 8080 (0 = disabled)
    token: string;       // default: ""
  };
  services: Record<string, unknown>;  // default: {}
};
```

Where `LogLevel` is `"fatal" | "error" | "warn" | "info" | "debug" | "trace"`.

Both persistence defaults change from `false` to `true`. `stateToggles` moves to
the top level from the HomeKit service options. There is no web UI development
setting: the development workflow is a build-time watcher, and the server serves
its content-addressed assets identically in every environment.

The `httpServer.webUi` section is removed from this schema. The web UI is a
separate package that owns its own configuration; the core engine MUST NOT parse
or expose web UI settings. The engine learns nothing about the web UI from its
validated configuration.

The Shelly MQTT RPC source identifier (`MQTT_SHELLY_RPC_SRC`, default
`"ts-home-automation"`) is unchanged by the package rename. It is an on-wire
value two instances sharing a broker use to disambiguate RPC responses, so its
default MUST remain `"ts-home-automation"`; the rename covers package names, the
binary name, and import paths only.

#### Scenario: Persistence defaults are enabled

- **WHEN** configuration is loaded with no persistence variables set
- **THEN** both `state.persist` and `deviceRegistry.persist` resolve to `true`

#### Scenario: State toggles default to empty

- **WHEN** no state toggles are configured
- **THEN** `stateToggles` is an empty list and no toggle devices are exposed

#### Scenario: Core config has no web UI settings

- **WHEN** the validated core configuration is inspected
- **THEN** it contains no web UI section, regardless of the `WEB_UI_*`
  environment variables that may be set

### Requirement: Environment Variable Mapping

The core schema MUST map these environment variables:

| Environment Variable | Config Path |
|---------------------|-------------|
| `MQTT_HOST` | `mqtt.host` |
| `MQTT_PORT` | `mqtt.port` |
| `MQTT_USERNAME` | `mqtt.username` |
| `MQTT_PASSWORD` | `mqtt.password` |
| `ZIGBEE2MQTT_PREFIX` | `zigbee2mqttPrefix` |
| `LOG_LEVEL` | `logLevel` |
| `STATE_PERSIST` | `state.persist` |
| `STATE_FILE_PATH` | `state.filePath` |
| `AUTOMATIONS_RECURSIVE` | `automations.recursive` |
| `DEVICE_REGISTRY_ENABLED` | `deviceRegistry.enabled` |
| `DEVICE_REGISTRY_PERSIST` | `deviceRegistry.persist` |
| `DEVICE_REGISTRY_FILE_PATH` | `deviceRegistry.filePath` |
| `HTTP_PORT` | `httpServer.port` |
| `HTTP_TOKEN` | `httpServer.token` |

`WEB_UI_ENABLED` and `WEB_UI_PATH` MUST NOT appear in the core schema's mapping;
they are parsed by `@ts-ha/web-ui` for its own options.

`HTTP_TOKEN` remains the core mapping for `httpServer.token`, and it is the
source of the web UI's auth token: the registering entry point passes the
resolved `httpServer.token` to the web UI plugin. `@ts-ha/web-ui` MUST NOT read
`HTTP_TOKEN` itself.

#### Scenario: Web UI variables are not part of core config

- **WHEN** `WEB_UI_ENABLED` is set in the environment and the core configuration
  is loaded
- **THEN** the core configuration is unaffected and contains no web UI setting

### Requirement: Boolean Coercion

The system MUST coerce boolean environment variables tolerantly — matching is case-insensitive and ignores surrounding whitespace:
- Truthy: `"true"`, `"1"`, `"yes"`, `"on"` (any letter case, trimmed)
- Falsy: `"false"`, `"0"`, `"no"`, `"off"` (any letter case, trimmed)
- Undefined/missing: `undefined` (falls through to Zod default)

A value that does not match any recognized token MUST NOT throw an uncaught error. The coercion MUST be performed inside the schema so any failure is reported through the normal validation-failure path (formatted error message + `process.exit(1)`), consistent with all other config validation.

#### Scenario: Uppercase boolean is coerced

- **WHEN** an environment variable is set to `"TRUE"` or `"On"`
- **THEN** it is coerced to the corresponding boolean without throwing

#### Scenario: Invalid boolean fails gracefully

- **WHEN** a boolean environment variable is set to an unrecognized value (e.g. `"maybe"`)
- **THEN** the system reports a formatted validation error and exits via `process.exit(1)`, rather than throwing an uncaught `ZodError` with a raw stack trace

### Requirement: Validation Failure

The system MUST call `process.exit(1)` and print formatted Zod errors when validation fails.

#### Scenario: Invalid configuration exits with formatted errors

- **WHEN** the environment fails schema validation
- **THEN** the formatted Zod errors are printed and the process exits with
  status 1

### Requirement: Services Passthrough

The `services` field MUST be an open record (`z.record(z.string(), z.unknown())`). Services read their own slice of this record. This allows adding new service configurations without modifying the config schema.

#### Scenario: A new service key needs no schema change

- **WHEN** a service-specific key is present under `services`
- **THEN** it is preserved as an open record so the service can read its own
  slice without modifying the config schema

### Requirement: State Flush Interval Setting

The configuration schema MUST include a state flush interval, controlling how
long state mutations are coalesced before being written behind.

- Environment variable: `STATE_FLUSH_MS`
- Type: non-negative integer, milliseconds
- Default: `1000`
- A value of `0` means "write on every mutation"

The setting MUST only take effect when state persistence is enabled. An invalid
or negative value MUST be rejected by schema validation on the same terms as
every other setting.

#### Scenario: Default applies when unset

- **WHEN** `STATE_FLUSH_MS` is not set
- **THEN** the configured flush interval is the default

#### Scenario: Invalid value fails validation

- **WHEN** `STATE_FLUSH_MS` is set to a negative or non-numeric value
- **THEN** configuration validation fails with a descriptive message

### Requirement: Device Source Refresh Interval Settings

The configuration schema MUST include refresh intervals for device sources whose
transports do not push state.

- `SHELLY_POLL_MS` — refresh interval for HTTP-transport Shelly devices,
  non-negative integer milliseconds, retaining the existing default
- `NANOLEAF_POLL_MS` — refresh interval for Nanoleaf devices, non-negative
  integer milliseconds

An interval MUST only apply to devices whose transport does not push state.
Devices with push-capable transports MUST NOT be polled regardless of these
settings.

#### Scenario: Push-capable devices ignore the interval

- **WHEN** `SHELLY_POLL_MS` is configured and a Shelly device is registered with
  MQTT transport
- **THEN** that device is not polled

#### Scenario: Interval is validated

- **WHEN** a refresh interval is set to a negative value
- **THEN** configuration validation fails with a descriptive message

### Requirement: State Toggle Configuration Location

State toggles MUST be configured at engine level rather than as an option of any
individual service, because they are presented as devices to every consumer of
the shared device sources and are not specific to the HomeKit bridge.

Each entry MUST identify the state key to expose and the display name to present
it under. Only explicitly configured keys are exposed; the engine MUST NOT derive
toggles from the contents of the state store.

This relocates the setting from the HomeKit service options. A deployment that
supplies state toggles under the HomeKit service options MUST fail validation
with a message naming the new location, rather than silently ignoring them.

A configured key that falls within the state store's reserved internal namespace
MUST fail validation. Reserved keys hold room assignments and automation enabled
flags; exposing one as a toggle would present it as a user-facing switch and
would attempt writes the store rejects. The allowlist prevents the engine from
deriving such keys on its own, and this prevents an operator from naming one
explicitly.

#### Scenario: A reserved key cannot be configured as a toggle

- **WHEN** a state toggle names a key in the reserved internal namespace
- **THEN** configuration validation fails with a message identifying the key as
  reserved

#### Scenario: Toggles are configured independently of HomeKit

- **WHEN** state toggles are configured and the HomeKit bridge is disabled
- **THEN** configuration validates and the toggles are exposed as devices

#### Scenario: The old location is rejected, not ignored

- **WHEN** state toggles are supplied under the HomeKit service options
- **THEN** configuration validation fails with a message naming the engine-level
  setting to use instead

### Requirement: Persistence Defaults

State persistence and device registry persistence MUST both be enabled by
default.

- `STATE_PERSIST` — default `true`
- `DEVICE_REGISTRY_PERSIST` — default `true`

Both remain explicitly disablable. The defaults MUST agree with each other, so
that an operator does not have to reason about one store persisting while the
other does not.

Because both reverse their previous default, the change MUST be documented as
breaking in operator-facing configuration documentation, noting that an upgraded
deployment which never set either variable will begin writing files it did not
write before.

#### Scenario: Both default to enabled

- **WHEN** neither `STATE_PERSIST` nor `DEVICE_REGISTRY_PERSIST` is set
- **THEN** both the state store and the device registry persist and restore
  across restarts

#### Scenario: Either can be disabled explicitly

- **WHEN** a persistence variable is explicitly set to false
- **THEN** that store performs no writes

### Requirement: Energy Monitoring Configuration

The configuration schema MUST include an `energy` section governing the rolling
energy history, mapped from environment variables:

| Environment Variable | Config Path | Default | Meaning |
|---|---|---|---|
| `ENERGY_SAMPLE_MS` | `energy.sampleIntervalMs` | `60000` | Interval between power-history samples |
| `ENERGY_HISTORY_MINUTES` | `energy.historyMinutes` | `1440` | Rolling window; `0` disables history |

Both values MUST be non-negative integers. A sampling interval of `0` MUST be
rejected or normalized so that history cannot be sampled at zero interval. When
`historyMinutes` is `0`, history is disabled and the engine MUST still expose
current totals.

#### Scenario: Energy defaults are applied

- **WHEN** configuration is loaded with no energy variables set
- **THEN** `energy.sampleIntervalMs` is `60000` and `energy.historyMinutes` is
  `1440`

#### Scenario: History can be disabled

- **WHEN** `ENERGY_HISTORY_MINUTES` is `0`
- **THEN** history is disabled and current totals remain available

### Requirement: Weather Location Configuration

The configuration schema MUST include a `weather` section providing an optional
default location and a bounded forecast horizon, mapped from environment
variables:

| Environment Variable | Config Path | Default | Meaning |
|---|---|---|---|
| `WEATHER_LATITUDE` | `weather.latitude` | _unset_ | Default latitude |
| `WEATHER_LONGITUDE` | `weather.longitude` | _unset_ | Default longitude |
| `WEATHER_FORECAST_DAYS` | `weather.forecastDays` | `3` | Requested forecast days, bounded to a maximum |

Latitude and longitude MUST be valid ranges when set, and MUST both be set for
a default location to be considered configured. `forecastDays` MUST be clamped
to a small maximum. When no default location is configured, the weather endpoint
requires the client to supply one.

#### Scenario: A complete location is required

- **WHEN** only one of `WEATHER_LATITUDE` or `WEATHER_LONGITUDE` is set
- **THEN** no default location is considered configured

#### Scenario: Forecast days are bounded

- **WHEN** `WEATHER_FORECAST_DAYS` exceeds the maximum
- **THEN** it is clamped to the maximum rather than used unbounded

#### Scenario: Out-of-range coordinates are rejected

- **WHEN** a configured latitude or longitude is outside its valid range
- **THEN** startup validation fails with a descriptive error

### Requirement: Device State Persistence

Persistence of last-known device state MUST be enabled by default, matching the
state store and device registry defaults, so a deployment that has never set the
variable begins persisting after upgrading. It MUST be controlled by
`DEVICE_STATE_PERSIST` and written to the path in `DEVICE_STATE_FILE` (default
`./device-state.json`).

#### Scenario: Persistence is enabled when unset

- **WHEN** `DEVICE_STATE_PERSIST` is not set
- **THEN** the device state store persists and restores state across restarts

#### Scenario: Persistence can be disabled explicitly

- **WHEN** `DEVICE_STATE_PERSIST` is set to a false value
- **THEN** no device state file is written and the store starts empty

### Requirement: Device State Write Debounce

The debounce window between coalesced device-state writes MUST be configurable
via `DEVICE_STATE_FLUSH_MS`, defaulting to `1000` and treating `0` as saving on
every write.

#### Scenario: Writes are debounced

- **WHEN** many observations arrive within the debounce window
- **THEN** at most one write is performed after the window elapses

#### Scenario: An invalid flush interval fails validation

- **WHEN** `DEVICE_STATE_FLUSH_MS` is set to a non-numeric value
- **THEN** configuration validation fails with a formatted error naming the
  setting
