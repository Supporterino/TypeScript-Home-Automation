## Why

HomeKit accessories periodically lose their room assignment, names, scenes, and automations. Investigation on the live cluster (`@ts-ha/core@0.7.1`) showed the cause is not lost pairing data — `/app/state/HAP` is on a persistent volume and both controllers remain paired — but **accessory identity churn caused by startup ordering**:

- The engine starts service plugins (step: `serviceRegistry.startAll`) before it starts the device sources. `HomekitService.onStart()` therefore publishes the HAP bridge while `ShellyDeviceSource.list()` and `StateDeviceSource.list()` are still empty, because those inventories are only populated in `start()`.
- Every restart publishes a bridge without all Shelly accessories and without state toggles, then adds them minutes later. Apple Home sees the accessories as removed and deletes them from the home (room, scenes, automations).
- `hap-nodejs`'s unused-ID purge then deletes their UUID→AID mappings during `publish()` and on every `/accessories` sync, so re-added accessories get new AIDs and are new accessories to HomeKit.

Live evidence: 65 accessories but `|nextAID = 851`; only the statically-enumerated Nanoleaf kept its old AID (55), all other current accessories sit in one fresh block (786–850), and `state:alarm_mode` is not bridged at all because its state never changes to trigger a re-add.

The same purge makes any transient disappearance destructive: `DeviceCatalogSource` unbridges a device missing from a single `bridge/devices` payload and never re-adds it until that device reports again.

## What Changes

Three phases, each independently shippable but all targeting one invariant: **an accessory that HomeKit has ever seen must never silently disappear or change identity.**

### Phase 1 — Publish only after the device surface is ready

- Add an optional `onEngineReady()` hook to `ServicePlugin` and a matching `notifyEngineReady()` phase in `ServiceRegistry`, invoked by the engine after device sources have started and automations have been registered.
- `HomekitService` prepares the bridge and accessory sources in `onStart()` but defers `bridge.publish()` to `onEngineReady()`. Publish waits (bounded, default 20 s) until every available source reports `hasEnumerated`, so a cold start with a missing/stale device-registry seed still publishes the full set once Zigbee2MQTT has sent `bridge/devices`.
- Re-enumerate visible devices immediately before publish so devices whose inventory is populated during `start()` (Shelly, state toggles) are present.
- Add a bounded fallback timer so a standalone `HomekitService` (unit tests, non-engine embedding) still publishes.

### Phase 2 — Never destroy accessory identity

- Call `bridge.disableUnusedIDPurge()` when the bridge is created, so UUID→AID and UUID→IID mappings survive absence and are never recycled to a different accessory.
- Make `DeviceCatalogSource` reconciliation additive: devices that reappear are re-added without waiting for a state event; a device missing from one payload no longer unbridges its accessory. Removing an accessory becomes explicit (hide/purge), not a side effect of enumeration gaps.

### Phase 3 — Persist the accessory catalog (cold-start durability)

- Persist a small accessory catalog (`accessory-catalog.json`) in the configured `persistPath`: qualified id, source, device id, display name, capabilities, the accessory UUID that was actually used, and `lastSeenAt`.
- On startup, rebuild catalogued accessories **before** publish, so the bridge advertises the same accessory set even when neither the device registry seed nor a live enumeration is available yet.
- Prune an entry only when its source has enumerated in the current run and the device has been absent beyond a configurable retention window (default 30 days); entries from unavailable sources are never pruned.
- Keep the existing UUID derivation unchanged for every first-seen device, and reuse the persisted UUID thereafter, so a future seed change cannot orphan an accessory.

### Diagnostics

- Log the absolute `persistPath`, whether `AccessoryInfo`/`IdentifierCache` exist, the number of paired controllers, the accessory count at publish, the enumeration wait duration, and a warning when publish falls back to a timeout.

**BREAKING (behavioural, not wire-level):** a device that disappears no longer has its accessory removed from the bridge; it stays bridged with its last-known state until it is hidden or aged out. This changes the documented "device disappears → accessory removed" behaviour.

## Capabilities

### New Capabilities

- None. The change extends existing capabilities only.

### Modified Capabilities

- `openspec/specs/homekit/spec.md`:
  - `Startup Behavior` — publish is deferred until the engine-ready phase and gated on source enumeration; sources must be enumerated before publish.
  - `ServicePlugin Implementation` — add `onEngineReady()`; `onStart()` no longer publishes.
  - `Dynamic Device Management` — absence keeps the accessory; reconciliation is additive; removal is explicit.
  - ADD `Accessory Identity Persistence` — AID/IID purging disabled, persisted accessory catalog, restore-before-publish, retention pruning, UUID reuse.
  - ADD `Startup Diagnostics` — required startup diagnostics for persist path, HAP storage presence, and publish readiness.
  - MODIFY `Configuration` — align the stale constructor/options text with the shipped source-neutral `HomekitService(logger, devices, options, visibility)` surface and document the new readiness options (`readyTimeoutMs`, `accessoryRetentionDays`).
- `openspec/specs/service-registry/spec.md`:
  - MODIFY `ServicePlugin Lifecycle` — add `notifyEngineReady(context)`, its ordering, timeout, and error-isolation rules.
- `openspec/specs/engine/spec.md`:
  - MODIFY `Startup Sequence (start())` — add the explicit engine-ready phase after device sources and automation discovery, and state that no plugin may observe a partially enumerated device surface.

## Impact

- **Packages:** `@ts-ha/core` only — `engine.ts`, `services/service-plugin.ts`, `services/service-registry.ts`, `services/homekit-service.ts`, `services/homekit-sources/device-catalog-source.ts`, `services/homekit-descriptor-factory.ts` (optional explicit UUID input), plus a new accessory-catalog module under `services/` or `state/`.
- **No changes** to `@ts-ha/shared` wire contracts, `@ts-ha/web-ui`, or `@ts-ha/cli`. `HomekitStatus` is unchanged.
- **Docs:** `docs/services/homekit.md` (startup semantics, identity guarantees, persistence checklist, troubleshooting), and a note in `docs/deployment.md` that the HomeKit `persistPath` must be on the same durable volume as the state stores.
- **Specs:** the three capabilities above; the homekit delta also corrects a configuration section that no longer matches the shipped constructor.
- **Operator impact:** no re-pairing. Existing AIDs are preserved because UUID seeds and the identifier cache are untouched; the next restart simply stops dropping and renumbering accessories.

## Non-Goals

- Changing the bridge UUID, the user-configured `username`, port, PIN, or accessory UUID seeds.
- A UI for deleting stale accessories; hiding a device remains the supported explicit removal path (a purge endpoint may come later).
- Reworking the device registry's save cadence or the MQTT reconnect policy (the catalog plus the ready gate make the bridge resilient to both).
- Reinterpreting or rewriting the legacy source-specific sections of the `homekit` spec (per-family factories), beyond the configuration section explicitly corrected here.
- Supporting multiple simultaneous bridges with the same `username` or running multiple replicas of the engine.
