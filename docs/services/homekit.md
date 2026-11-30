# HomeKit Bridge

The built-in `HomekitService` runs a [HAP-NodeJS](https://github.com/homebridge/HAP-NodeJS) bridge inside the automation engine. It exposes every device from the engine's shared, unified device layer — Zigbee2MQTT devices, Shelly devices, Nanoleaf-derived devices, and boolean `StateManager` state toggles — as HomeKit accessories in real time. No separate Homebridge process required.

The bridge itself is source-agnostic: it owns the HAP bridge lifecycle (publish/unpublish, pairing PIN, port, persist path, the accessory map, the status endpoint) and reads every device family through `Engine.devices` (the aggregate device accessor) rather than talking to Zigbee2MQTT, MQTT, or Shelly RPC directly.

---

## Prerequisites

- **`Engine.devices` is always present** — an unconfigured or disabled device family (no `DEVICE_REGISTRY_ENABLED`, no `ShellyService`, no `stateToggles`) simply contributes no devices; it does not prevent the bridge from starting.
- `hap-nodejs` is already bundled as a dependency of `@ts-ha/core`. No additional installation is needed.

---

## Registering the service

Pass a `HomekitService` factory to the `services.homekit` field in your entry point.
The factory receives a single **`HomekitServiceContext`** object carrying the
dependencies HomeKit needs, so there is no circular reference between the factory
and the `engine` object:

```ts
import { createEngine, HomekitService, HOMEKIT_SERVICE_KEY } from "@ts-ha/core";

const engine = createEngine({
  automationsDir: "./automations",
  services: {
    [HOMEKIT_SERVICE_KEY]: ({ logger, devices, deviceVisibility }) =>
      new HomekitService(logger, devices, { pinCode: "031-45-154" }, deviceVisibility),
  },
});

await engine.start();
```

> **Note:** `HomekitService` uses a dedicated `HomekitServiceFactory` type
> `(ctx: HomekitServiceContext) => HomekitService` instead of the generic
> `ServiceFactory<T>`. The context object contains `http`, `logger`, `devices`
> (the engine's aggregate device accessor), and `deviceVisibility` (the
> persisted, per-device hidden flag the bridge filters exposure through), all
> resolved by the engine before the factory is called.
>
> **Breaking change:** earlier versions took a 6-argument constructor
> `new HomekitService(mqtt, logger, deviceRegistry, shelly, state, options)`
> and a factory receiving `{ http, logger, mqtt, deviceRegistry, shelly, state }`.
> `HomekitService` now reads every device family through the shared device
> layer instead: `new HomekitService(logger, devices, options, visibility)`,
> with a factory receiving `{ http, logger, devices, deviceVisibility }`.

### Bridging Shelly devices

To expose Shelly plugs, switches, and covers, register a `ShellyService` with the
appropriate device `type` — no separate HomeKit wiring is needed, since
`HomekitService` reads every registered device through `Engine.devices`:

```ts
import { createEngine, HomekitService, ShellyService } from "@ts-ha/core";

const engine = createEngine({
  automationsDir: "./automations",
  services: {
    shelly: ({ http, mqtt, logger }) => {
      const shelly = new ShellyService(http, mqtt, logger);
      shelly.register("living_room_plug", "192.168.1.50");          // type defaults to "switch"
      shelly.register("kitchen_outlet", "192.168.1.51", "outlet");
      shelly.register("bedroom_blind", "192.168.1.60", "cover");
      // MQTT-transport devices are bridged via push status instead of polling:
      shelly.register("garage_plug", { transport: "mqtt", topicPrefix: "shellyplus1-a8032abe54dc" });
      return shelly;
    },
    homekit: ({ logger, devices, deviceVisibility }) =>
      new HomekitService(logger, devices, { pinCode: "031-45-154" }, deviceVisibility),
  },
});
```

The Shelly device source (shared with the web UI) keeps HTTP-transport devices'
state fresh on the `SHELLY_POLL_MS` interval, and routes HomeKit write-back
through `ShellyService` methods (`turnOn`/`turnOff` for switches/outlets,
`coverGoToPosition` for covers) regardless of transport. MQTT-transport devices
are excluded from the poll loop — instead, the source subscribes to each
device's `<topicPrefix>/events/rpc` for instant `NotifyStatus` push updates and
`<topicPrefix>/online` to track reachability from its LWT presence topic.
Because automations register Shelly devices *after* services start, the
device source reacts to registration events, so devices registered at any
time — including at runtime — are bridged automatically. See
[Shelly Devices](shelly.md) for MQTT transport registration and required
on-device setup.

### Bridging state toggles

Automations already communicate through the shared `StateManager` (e.g.
`night_mode`, `away_mode` booleans). Configuring `stateToggles` at the engine
level exposes any boolean state key as a device — controllable from HomeKit
*and* the web UI, whether or not HomeKit is even enabled — giving automations
a human-controllable interface without writing MQTT or HTTP glue:

```ts
import { createEngine, HomekitService } from "@ts-ha/core";

const engine = createEngine({
  automationsDir: "./automations",
  stateToggles: [
    { stateKey: "night_mode", name: "Night Mode" },
    { stateKey: "away_mode", name: "Away Mode" },
  ],
  services: {
    homekit: ({ logger, devices, deviceVisibility }) =>
      new HomekitService(logger, devices, { pinCode: "031-45-154" }, deviceVisibility),
  },
});
```

> **Breaking change:** `stateToggles` is engine-level configuration now, not a
> `HomekitService` option — a source consumed by both HomeKit and the web UI
> cannot live inside one of them. Passing `stateToggles` under
> `services.homekit`'s options throws, naming this new location.

State toggles sync bidirectionally:

- **State → Home app:** when an automation calls `state.set("night_mode", true)`
  (or deletes the key), the corresponding switch's `On` characteristic updates
  immediately. A missing key reads as OFF at startup.
- **Home app → state:** flipping the switch writes a real boolean via
  `StateManager.set(stateKey, value)`, which fires `state`-trigger automations.

Each toggle's HomeKit UUID is seeded from its state key, so renaming the display
`name` in configuration does not orphan the accessory in the Home app. Duplicate
state keys are skipped with a warning. When `stateToggles` is empty or omitted,
the state device source creates no devices and does not affect the bridge.

---

## Options

```ts
new HomekitService(logger, devices, {
  pinCode: "031-45-154",        // required — shown in the Home app when pairing
  bridgeName: "My Home Bridge", // optional, default: "TS-Home-Automation"
  port: 47128,                  // optional, default: 47128
  username: "CC:22:3D:E3:CE:F8",// optional, default: "CC:22:3D:E3:CE:F8"
  persistPath: "./homekit-persist", // optional, default: "./homekit-persist"
  bind: ["net1"],               // optional — restrict mDNS to specific interfaces
  readyTimeoutMs: 20000,        // optional, default: 20000 — readiness wait before publish
  accessoryRetentionDays: 30,   // optional, default: 30 — 0 disables pruning
}, visibility)
```

The fourth constructor argument, `visibility`, is the engine's persisted device-visibility store — the same object the factory context exposes as `deviceVisibility`. Pass it through from the factory rather than constructing one.

| Option | Type | Default | Description |
|---|---|---|---|
| `pinCode` | `string` | _(required)_ | HAP pairing PIN in `XXX-XX-XXX` format |
| `bridgeName` | `string` | `"TS-Home-Automation"` | Display name shown in the Apple Home app |
| `port` | `number` | `47128` | TCP port for the HAP server |
| `username` | `string` | `"CC:22:3D:E3:CE:F8"` | Bridge MAC address — must be unique per bridge on your network |
| `persistPath` | `string` | `"./homekit-persist"` | Directory for HAP pairing data, the identifier cache, and the accessory catalog; created automatically if missing. Resolved to an absolute path at runtime. See [Persistence](#persistence). |
| `bind` | `string \| string[]` | _(all interfaces)_ | Restrict mDNS advertisement to specific network interfaces or IPs. Interface names (e.g. `"eth0"`) are preferred over IPs because they survive address changes. For containers see below. |
| `readyTimeoutMs` | `number` | `20000` | Maximum time, in ms, publication waits for every available, started device source to finish its initial enumeration before publishing anyway. A source that threw while starting is not waited on. Also the delay of the fallback timer used when the service runs without an engine-ready signal. See [Startup and publication](#startup-and-publication). |
| `accessoryRetentionDays` | `number` | `30` | Days a catalogued accessory may stay absent — while its source has enumerated — before its catalog entry is pruned. `0` disables pruning. See [Removing an accessory](#removing-an-accessory). |

> `pollIntervalMs` and `stateToggles` are still accepted on the options type for
> a smoother upgrade path, but are deprecated: `pollIntervalMs` has no effect
> (each device source owns its own poll interval — `SHELLY_POLL_MS`,
> `NANOLEAF_POLL_MS`) and `stateToggles` throws when set (see above).

---

## Startup and publication

`HomekitService` separates **preparing** the bridge from **publishing** it, because a HomeKit controller treats an accessory missing from a newly published bridge as removed — it drops the accessory from its room and deletes its scenes and automations. Publication is therefore gated on the device surface rather than happening during service startup.

1. **Preparation** happens in the service's `onStart()`: `hap-nodejs` is loaded, the HAP storage path is set to the absolute `persistPath`, `accessory-catalog.json` is loaded, the bridge is created with its stable UUID, unused AID/IID purging is disabled, catalogued accessories are seeded, every currently visible device is added, and the accessory source starts. `bridge.publish()` is **not** called.
2. **Publication** is deferred to the engine-ready phase (`onEngineReady()`), which runs after the engine has attempted to start every device source and automations have been registered. The hook returns immediately and waits in the background, so an unavailable device source never delays engine readiness.
3. **The readiness gate** first waits for the engine's `deviceSourcesStarted` signal, bounded by `readyTimeoutMs` (default 20 s) — the engine resolves it once it has attempted every device source's `start()`, so the engine-ready path finds it already settled, and a standalone service whose context carries no signal proceeds at once. It then polls the shared device layer every 100 ms until every *available* source **that started** reports that it has enumerated, bounded by `readyTimeoutMs` again. Unavailable sources are ignored — they have nothing to contribute to this run — and so are sources that threw while starting: they never enumerate, so the gate does not wait on them and never names them in the timeout warning.
4. **A final refresh** re-enumerates every visible device immediately before publishing and adds any accessory not already bridged. This is what makes devices whose inventory is populated inside a source's own `start()` — Shelly devices, state toggles — present at publication instead of appearing minutes later.
5. **The bridge publishes once** with the accessory set it has. The engine-ready path and the fallback timer share a single in-flight publication, so the two can never publish twice.

When a source does not enumerate within `readyTimeoutMs` the bridge publishes anyway and logs a warning naming the sources still pending: waiting forever would leave the bridge permanently dark, and the warning is what distinguishes a slow source from an identity problem (see [Troubleshooting](#troubleshooting)).

If `bridge.publish()` itself fails, the service stops every source it started, clears the bridge, and reports `running: false` through the status API; the engine keeps running.

> **This is a behavioural change, not a wire-level one.** `HomekitStatus`, the
> HTTP API, the pairing PIN, the port, `username`, and the HAP pairing data on
> disk are unchanged. There is no configuration migration and no re-pairing:
> existing AIDs are kept because the UUID seeds and the persisted
> `IdentifierCache` are untouched.

### Standalone use

An embedded or standalone `HomekitService` — unit tests, or a host that is not the engine — never receives the engine-ready signal. An `unref()`'d fallback timer publishes after `readyTimeoutMs`, so the bridge is never left permanently dark. The trade-off is that such a bridge may start advertising up to `readyTimeoutMs` after the process starts; the phase-signal wait is skipped when the context carries no signal, but the enumeration gate still applies to any source the host started itself.

When a source (typically Zigbee2MQTT) is offline at startup, the readiness gate may delay mDNS advertisement by up to `readyTimeoutMs`. Controllers keep their records and show the accessories as *No Response* for that window — far less harmful than serving a partial accessory list.

---

## Pairing

1. Start the engine — the bridge is announced via mDNS once the device surface has been enumerated (see [Startup and publication](#startup-and-publication)).
2. Open the **Home** app on iPhone/iPad, tap **+** → **Add Accessory** → **More options**.
3. Select the bridge (it will appear as `bridgeName`).
4. Enter the `pinCode` when prompted.
5. All supported devices (Zigbee, Shelly, and state toggles) are exposed as individual accessories inside the bridge.

---

## Supported device types

Every device family is projected onto HomeKit from the same source-neutral
capability vocabulary (`design.md D22`) — the same one the web UI's generic
device renderer consumes — so support here does not depend on
family-specific code.

### Zigbee2MQTT

| Zigbee capability | HomeKit service |
|---|---|
| On/off + brightness | Lightbulb (dimmable) |
| On/off + brightness + color temperature | Lightbulb (white spectrum) |
| On/off + brightness + color (XY or HS) | Lightbulb (full color) |
| On/off only (no brightness) | Switch / Outlet |
| `occupancy` | Motion Sensor |
| `contact` | Contact Sensor |
| `water_leak` | Leak Sensor |
| `temperature` | Temperature Sensor |
| `humidity` | Humidity Sensor |
| `battery` | Battery level (added to any type above) |

Devices that expose none of the above capabilities are silently skipped.

### Shelly

| Shelly `type` | HomeKit service |
|---|---|
| `"switch"` (default) | Switch |
| `"outlet"` | Outlet |
| `"cover"` | Window Covering |

For covers, position maps to `CurrentPosition` (0 = closed, 100 = open) and
movement maps to `PositionState` (`opening` → increasing, `closing` →
decreasing, otherwise stopped). An **uncalibrated** cover (no reported
position) is still exposed but reports position `0` and logs a calibration
warning.

### State toggles

| Configured `stateToggles` entry | HomeKit service |
|---|---|
| `{ stateKey, name }` | Switch — `On` mirrors the state key's value bidirectionally |

---

## Accessory identity

A HomeKit controller identifies a bridged accessory by its bridge pairing and its `aid` (accessory id). An accessory that comes back with a different `aid` is a **new** accessory to the controller: its room assignment, name, scenes, and automations are gone. The bridge therefore treats accessory identity as durable state:

- **The UUID is frozen.** The UUID an accessory was first created with is recorded in `accessory-catalog.json` and reused on every later run. The existing UUID seeds are unchanged for a first-seen device, so upgrading preserves the AIDs already on disk; if the seed derivation ever changes, the persisted UUID wins and the accessory keeps its identity.
- **AIDs are never recycled.** Unused AID/IID purging is disabled on the bridge, so a UUID→AID mapping survives an absence and is never handed to a different accessory. The cost is that `IdentifierCache.<MAC>.json` keeps an entry for every UUID ever seen — bounded by the number of distinct accessories the home has ever had.
- **A cold start still advertises the full set.** Catalogued accessories are recreated before publication, so the bridge advertises the same accessory set — with the same AIDs — even when neither the device registry snapshot nor a live enumeration is available yet.
- **A capability change is a service change, not a new accessory.** When a live device's capabilities no longer match what its accessory was built from, the accessory is rebuilt with the **same UUID**, so only its service set changes.
- **A reappearing device returns as the same accessory.** It is re-added without waiting for a further state event, keeping the AID it had before the absence.

The net effect: an accessory that HomeKit has ever seen does not silently disappear or change identity. A device that is re-added — after a re-interview, a Zigbee2MQTT re-pairing, or a Shelly that came back — returns to the room, name, scenes, and automations it already had.

**The first run after upgrading creates the catalog.** An upgraded install has no `accessory-catalog.json` yet, so that first run loads nothing, bridges whatever the device sources enumerate (plus the readiness gate's final refresh), and writes the file as devices are recorded. Nothing restores an accessory its source has not reported within `readyTimeoutMs`, so upgrade while every device source is healthy: that makes the first publication complete and writes the catalog with the full set — the startup diagnostics entry reports it as `catalogEntries` on the next start. From the cold start after that, the catalog is restored before publication and protects the accessory set even when a source is unavailable.

---

## Dynamic accessories

The bridge reacts to device changes at runtime, through the shared device layer:

- **A device appears** (a Zigbee join, a Shelly registration, a Nanoleaf/state toggle becoming known) — an accessory is created and added to the bridge immediately.
- **A device disappears** — its accessory **stays bridged with its last-known state**. It is not removed as a side effect of an enumeration result.
- **A device reappears** — its accessory is re-added without waiting for a state event, with the same UUID and therefore the same AID. Reconciliation is additive.
- **A device's state changes** (push-backed or on the next poll) — the accessory's characteristics are updated in real time so the Home app always shows the current state.
- **A HomeKit write** dispatches a command through `Engine.devices`, which routes it to the owning device source's transport (MQTT for Zigbee, HTTP/MQTT RPC for Shelly, `StateManager.set()` for a toggle).

> **Behavioural breaking change:** earlier releases removed an accessory as soon
> as its device disappeared from a single enumeration. A disappearance is usually
> transient — a Zigbee2MQTT restart, an interrupted interview, a temporary MQTT
> gap — and the cost of guessing wrong is the user's room, scenes, and
> automations. A stale accessory is recoverable; deleted HomeKit automations are
> not.

### Removing an accessory

Removal is explicit, never a side effect of a device being absent:

- **Hide the device.** Hiding it through the visibility toggle on its card in the web UI removes its accessory from the bridge and drops its catalog entry, so a later restart does not resurrect it. The hidden flag is persisted state, so it survives a restart when `STATE_PERSIST` is enabled (the default).
- **Let it age out.** A catalog entry is pruned only when its source is available and has enumerated in the current run, the device is absent from the full enumeration, and it has not been seen for longer than `accessoryRetentionDays` (default 30). Pruning is evaluated once, immediately after the bridge publishes — never mid-run, where an enumeration gap is not evidence of absence. Entries whose source is unavailable are never pruned, and `accessoryRetentionDays: 0` disables pruning entirely.
- **Hide a decommissioned source's accessory explicitly.** Because retention requires an available, enumerated source, an accessory whose source is permanently unavailable — a removed Nanoleaf service, a device family you no longer register — is never pruned, and it has no card to click if the source contributes no devices. Take the `qualifiedId` from its entry in `persistPath/accessory-catalog.json`, percent-encode it as one path segment, and hide it directly:

```bash
curl -X PUT "http://localhost:8080/api/device-catalog/nanoleaf%3Apanels/hidden" \
  -H "Authorization: Bearer $HTTP_TOKEN"
```

The endpoint takes no request body, accepts an id no source currently yields, and responds `{ "qualifiedId": ..., "hidden": true }`; hiding removes the bridged accessory and drops its catalog entry, so a later restart does not resurrect it. The flag is persisted state, so it survives a restart when `STATE_PERSIST` is enabled (the default) — exactly as it does from the web UI. See [API Reference → HttpServer](../api-reference.md#httpserver).

There is no purge UI or API — hiding is the supported removal path.

---

## Persistence

`persistPath` (default `./homekit-persist`, resolved to an absolute path) holds everything that makes the bridge's identity survive a restart:

| File | Written by | Contents |
|---|---|---|
| `AccessoryInfo.<MAC>.json` | `hap-nodejs` | The bridge's pairing identity: username, PIN, signing keys, and every paired controller's public key and permission. Losing it means every controller must re-pair. |
| `IdentifierCache.<MAC>.json` | `hap-nodejs` | The UUID → AID/IID assignments for every accessory the bridge has served. With purging disabled, entries persist for accessories that are temporarily absent. |
| `accessory-catalog.json` | `HomekitService` | One entry per bridged accessory: qualified id, source, device id, display name, capabilities, the accessory UUID, and `lastSeenAt`. Written atomically through `accessory-catalog.json.tmp` with an `accessory-catalog.json.bak` backup; structural changes are coalesced on a ~1 s debounce (an observation alone refreshes `lastSeenAt` at most hourly) and the catalog is flushed on shutdown. |

`<MAC>` is the configured `username` with its colons removed and upper-cased — `CC:22:3D:E3:CE:F8` becomes `CC223DE3CEF8`.

### Persistence checklist

- Point `persistPath` at a **durable volume** — a Docker volume, a Kubernetes PVC, a host directory — that survives container and pod restarts.
- Put it on the **same volume as the state stores** (`STATE_FILE_PATH`, `DEVICE_REGISTRY_FILE_PATH`), so one backup captures the HomeKit pairing, the identifier cache, the accessory catalog, room definitions, and hidden-device flags together.
- The container user needs write access to the directory; without it, publication fails and `GET /api/homekit/status` keeps reporting `running: false` with an error entry after "HomeKit bridge publication failed" — the engine itself keeps running (see [Troubleshooting](#troubleshooting)).
- Back up the whole directory, not just `accessory-catalog.json`. Without `AccessoryInfo` a controller has to re-pair; without `IdentifierCache` every accessory is assigned a fresh AID, even though the catalog restores its UUID.
- Treat the directory as a secret: `AccessoryInfo` holds pairing keys. Never commit it.
- Do not point two engine instances at one `persistPath` — the catalog is not concurrency-safe. Each bridge already needs its own `username` and `port` (see [Multiple bridges](#multiple-bridges)).

---

## Multiple bridges

If you run multiple engine instances on the same network, each bridge **must** have a unique `username` (MAC address) and `port`:

```ts
// Instance A
new HomekitService(logger, devices, {
  pinCode: "031-45-154",
  username: "CC:22:3D:E3:CE:F8",
  port: 47128,
}, visibility);

// Instance B — different username and port
new HomekitService(logger, devices, {
  pinCode: "031-45-155",
  username: "DD:33:4E:F4:DF:A9",
  port: 47129,
}, visibility);
```

---

## Status API

The service registers a route on the shared HTTP server:

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/homekit/status` | Returns the current bridge status snapshot |

Example response:

```json
{
  "running": true,
  "bridgeName": "My Home Bridge",
  "port": 47128,
  "username": "CC:22:3D:E3:CE:F8",
  "persistPath": "/data/homekit-persist",
  "accessoryCount": 12
}
```

`persistPath` is always the absolute path in use. `running` becomes `true` only after the bridge has published (see [Startup and publication](#startup-and-publication)), and `accessoryCount` counts every bridged accessory, including the ones restored from the catalog before publication.

This endpoint is protected by the same `HTTP_TOKEN` bearer auth as all other `/api/*` routes.

---

## Running in Docker / Kubernetes

### Container networking & mDNS discovery

`hap-nodejs` advertises the bridge via **mDNS (Bonjour) multicast** so Apple devices can
discover it on the local network.  Docker bridge networks and Kubernetes pod network
namespaces **isolate multicast traffic** — the bridge starts and runs correctly, but
Apple Home cannot discover it.

Three options ranked by simplicity:

#### 1. Host networking (simplest)

| Platform | Fix |
|---|---|
| **Docker Compose** | `network_mode: host` on the service (see `docker-compose.yml`) |
| **Kubernetes** | `hostNetwork: true` in the pod spec (see `docs/deployment.md`) |

When using host networking:
- Docker: remove `networks` / `depends_on` blocks (they conflict with host mode) and
  use `localhost` or host IPs for service references.
- Kubernetes: `MQTT_HOST` must be an IP or hostname reachable from the host network,
  not a cluster-internal service DNS name.

#### 2. Multus CNI + macvlan + bind (Kubernetes, no hostNetwork)

Attach a secondary network interface with a LAN IP to the pod using
[Multus CNI](https://github.com/k8snetworkplumbingwg/multus-cni) and a macvlan
attachment.  Then use the `bind` option to advertise mDNS only on that interface:

```yaml
# NetworkAttachmentDefinition (applied once per namespace)
apiVersion: k8s.cni.cncf.io/v1
kind: NetworkAttachmentDefinition
metadata:
  name: lan-macvlan
spec:
  config: |
    {
      "cniVersion": "0.3.1",
      "type": "macvlan",
      "master": "eth0",
      "mode": "bridge",
      "ipam": {
        "type": "host-local",
        "subnet": "192.168.1.0/24",
        "rangeStart": "192.168.1.200",
        "rangeEnd": "192.168.1.210"
      }
    }
```

```yaml
# Pod (from docs/deployment.md) — add the annotation and bind option:
apiVersion: v1
kind: Pod
metadata:
  name: home-automation
  annotations:
    k8s.v1.cni.cncf.io/networks: lan-macvlan
spec:
  # hostNetwork: true  ← NOT needed with Multus
  containers:
    - name: engine
      env:
        - name: HOMEKIT_BIND
          value: net1   # the macvlan interface (first attachment = net1)
```

```ts
// Pass the bind value from the environment into HomekitServiceOptions:
bind: process.env.HOMEKIT_BIND?.split(",") ?? undefined,
```

The pod keeps its cluster network (eth0) for MQTT and HTTP while mDNS goes out the
macvlan interface (net1) directly onto the LAN.  Apple devices discover the bridge
at the macvlan IP.

#### 3. mDNS repeater (any environment)

If neither host networking nor Multus is available, run an mDNS repeater/proxy (e.g.
[avahi-reflector](https://man.archlinux.org/man/avahi-daemon.conf.5) in
reflection mode) to forward multicast between the container network and the host
network.  This approach is more complex and not covered here.

### Pairing data persistence

`hap-nodejs` uses `node-persist` for storage, and older versions of `node-persist` resolve relative paths against their own `__dirname` inside `node_modules` rather than `process.cwd()`. In a container this often points to a read-only layer, causing an `EACCES: permission denied` crash.

`HomekitService` resolves the configured `persistPath` to an **absolute path** before handing it to `hap-nodejs`, so `./homekit-persist` becomes `/app/homekit-persist` instead of `/app/node_modules/node-persist/src/storage/homekit-persist`.

For production deployments it is recommended to mount a dedicated volume and use an absolute path explicitly:

```ts
new HomekitService(logger, devices, {
  pinCode: "031-45-154",
  persistPath: "/data/homekit-persist",
}, visibility);
```

Make sure the container user has write access to that directory. The directory also keeps the identifier cache and the accessory catalog, so an ephemeral path loses pairing and identity together — see [Persistence](#persistence).

---

## Troubleshooting

The bridge logs what it decided at startup and at publication; together the entries distinguish a lost pairing, an identity problem, and a slow or unavailable device source.

### Startup diagnostics

The startup inspection entry — `HomeKit HAP storage inspected at startup` — reports:

- `persistPath` — the absolute directory the bridge is using
- `accessoryInfoFound` / `identifierCacheFound` — whether `AccessoryInfo.<MAC>.json` and `IdentifierCache.<MAC>.json` were found there
- `pairedControllers` — how many controllers are recorded in `AccessoryInfo`, or `null` when that file is absent or unreadable. The PIN and the pairing keys are never logged.
- `catalogEntries` — how many accessory catalog entries were loaded from `accessory-catalog.json`

The `HomeKit bridge prepared` entry that follows reports the effective `readyTimeoutMs`, the accessory count seeded before publication (`accessories`), and the started accessory sources (`sources`).

A warning — `HomeKit HAP storage holds no accessory information while the accessory catalog is not empty` — fires when the catalog has entries but `AccessoryInfo` is missing, and repeats `persistPath`, `catalogEntries`, and `identifierCacheFound`.

### Publication diagnostics

The `HomeKit bridge published` entry reports:

- `accessories` — the accessory count at publication
- `restoredFromCatalog` — how many of those came from the catalog rather than from a live enumeration
- `deviceSourcesWaitMs` — the time spent waiting for the engine's `deviceSourcesStarted` signal, `0` when the context carries no signal (a standalone service)
- `enumerationWaitMs` — the time spent waiting for source enumeration
- `pendingSources` — the available, started sources that had still not enumerated, empty when none

When `readyTimeoutMs` expires first, the warning `HomeKit publication proceeding before every device source enumerated` names the same `pendingSources` alongside `elapsedMs` and `timeoutMs`.

### What each symptom implies

| Symptom | Look at | Implication |
|---|---|---|
| Accessories keep losing rooms, names, and automations across restarts | Startup entry: `accessoryInfoFound`, `pairedControllers`, `catalogEntries`; publication entry: `accessories`, `restoredFromCatalog` | Pairing and storage are intact, so this is an identity problem — check whether `accessories` matches the devices you expect, and whether `pendingSources` or the timeout warning names a source. Churn stops with this build's publication, which is gated on the device sources having enumerated (up to `readyTimeoutMs`), and cold starts are protected once `accessory-catalog.json` has been written by a previous run; accessories that were already renumbered before the upgrade may need their room reassigned once. |
| The Home app asks to add the bridge again, or shows every accessory as unresponsive | Startup entry: `accessoryInfoFound: false`, or `pairedControllers: 0` | The pairing was lost. Restore `persistPath` from backup, or pair again. |
| The HAP-storage warning reports a non-empty catalog | Warning entry: `persistPath`, `catalogEntries`, `identifierCacheFound` | The catalog survived but the HAP storage files did not — typically a `persistPath` that is not durable, or a partially restored volume. Move it to a durable volume ([Persistence](#persistence)). |
| Publication warns with `pendingSources` and `elapsedMs` at the timeout | Warning entry: `pendingSources`, `elapsedMs`, `timeoutMs` | That source started but was slow to enumerate. The bridge published with what it had; catalogued accessories are still bridged, but live state may be stale until the source enumerates. Fix the source — no Home app action is needed. |
| Publication warns that the engine had not started every device source | Warning entry: `elapsedMs`, `timeoutMs`; publication entry: `deviceSourcesWaitMs` | `HomeKit publication proceeding before the engine started every device source` — the engine did not resolve its `deviceSourcesStarted` signal within `readyTimeoutMs`, so it was slow or stuck before starting its device sources (for example `mqtt.connect()` waiting out its connect timeout, or an earlier service plugin using up its per-plugin timeout). This is not an enumeration problem: the bridge waits out the bound and then runs the normal enumeration gate. |
| No publication entry, and `GET /api/homekit/status` reports `running: false` | Error entry after "HomeKit bridge publication failed" | `bridge.publish()` failed and the started sources were torn down. The engine itself is still running; resolve the port or interface conflict and restart. |
| Fewer accessories than expected, with no timeout warning | `GET /api/homekit/status` → `accessoryCount`, device catalog | The missing devices are hidden, expose no HomeKit capability, or come from a source that is unavailable or did not start — a source whose `start()` threw may still report `available`, but it never enumerates. |

---

## CLI dashboard

The interactive `ts-ha dashboard` includes a dedicated **HomeKit** tab (key `6`) showing:

- Bridge running/stopped status
- Number of registered accessories
- Full configuration (bridge name, HAP port, MAC address, pairing PIN, persist path)

When the service is not configured the tab displays a setup hint. The Overview tab (key `1`) also shows a **HomeKit: running / stopped** badge whenever the service is present.

---

## Web UI

The browser dashboard includes a **HomeKit** page in the navigation sidebar. It shows:

- Status cards: bridge running state, accessory count, HAP port, paired/offline badge
- A configuration panel with all bridge settings

When the service is not configured an informational notice is shown explaining how to register it.
