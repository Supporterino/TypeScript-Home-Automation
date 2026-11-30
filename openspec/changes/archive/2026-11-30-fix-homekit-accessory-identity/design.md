## Context

See `proposal.md` — Why. The constraints that shape the implementation:

- Engine startup is already ordered: plugins `onStart` (`engine.ts:637`) → MQTT connect (`:642`) → device sources start (`:646`) → device registry subscribes (`:656`) → automations register (`:658`). There is no later lifecycle point today.
- `AggregateDeviceSource.sources()` already reports `{ id, available, hasEnumerated }` (`device-sources/aggregate.ts:126-132`), backed by `DeviceSource.hasEnumerated`; Shelly completes it in `start()` (`shelly-source.ts:196-197`), Zigbee only when an authoritative `bridge/devices` arrives (`zigbee-source.ts:50-53`).
- `DeviceCatalogSource` is the single `AccessorySource` (`homekit-sources/device-catalog-source.ts`); it is fed `CreateAccessoryFromDescriptor` and the aggregate, and it currently reconciles by removal.
- hap-nodejs is a direct `@ts-ha/core` dependency (`hap-nodejs@^0.14.3`). `Accessory.publish()` loads `AccessoryInfo` + `IdentifierCache`, calls `_assignIDs()` with unused-ID purge enabled, and `handleAccessories()` calls `_assignIDs()` again on every `/accessories` request — so a controller sync during a partial window permanently drops mappings.
- Shared JSON persistence helpers already exist: `writeJsonAtomically` / `readJsonWithBackup` (`state/json-persistence.ts`), used by the device registry.

## Goals / Non-Goals

**Goals:**

- Publish a HomeKit bridge only after the engine's device surface is enumerated, without delaying engine readiness.
- Guarantee that an accessory's UUID and AID never change for a device HomeKit has already seen, across restarts and transient absences.
- Make a cold start with no live enumeration and no device-registry seed still advertise a complete, stable accessory set.
- Keep the change inside `@ts-ha/core`; no wire-contract, web UI, or CLI changes.

**Non-Goals (design-level):**

- Building a generic dependency-ordering framework for service plugins.
- Reworking `DeviceRegistry` save cadence or MQTT reconnect behavior.
- A user-facing purge UI/API for stale accessories (hiding remains the removal path).
- Rebuilding accessories on every capability change as a general feature; the catalog only adds a guarded rebuild when a restored accessory's capabilities are superseded by a live descriptor.

## Decisions

### D1 — Add an engine-ready lifecycle hook instead of reordering startup

Add `onEngineReady?(context: CoreContext): Promise<void>` to `ServicePlugin` and `notifyEngineReady(context)` to `ServiceRegistry`, called by `engine.start()` after step 11 (automations). The hook shares the registry's per-plugin timeout, child logger, and error isolation.

Alternatives considered:

- **Reorder `startAll` after device sources** — breaks the current contract that plugin routes/state exist before sources and MQTT; risks web-UI route timing; a much wider blast radius.
- **Emit an `engine.ready` event on the event bus** — adds an indirect subscription and unsubscription lifetime for a strictly ordered, one-shot lifecycle concern; the registry already owns plugin lifecycle.
- **Let HomeKit poll a readiness flag** — hidden timing dependency; no defined "after automations registered" point.

The hook is explicitly a prompt-return contract: plugins must schedule any waiting and return, so engine readiness is never gated on an unavailable source. `HomekitService.onEngineReady()` therefore starts a publish task and returns.

### D2 — Gate publication on `hasEnumerated` with a bounded poll

`HomekitService.publishWhenReady()` polls `devices.sources()` every 100 ms until every `available` source that started is enumerated, capped by `readyTimeoutMs` (default 20 000), then publishes. Polling is used because sources do not share a completion event; Shelly's enumeration completes inside `start()`, while Zigbee's completes asynchronously when `bridge/devices` arrives. A source that threw while starting is reported as `available` but never enumerates, so the gate ignores it rather than waiting out the full timeout for a source that can never satisfy it.

A fallback timer (`readyTimeoutMs`, `unref()`'d) publishes if `onEngineReady` never fires — standalone embedding and the existing unit-test harness. The fallback applies the same enumeration gate: a standalone service whose aggregate was never started reports every source as not started, so the gate is satisfied immediately and the bridge still publishes at about `readyTimeoutMs`; an engine that is merely slow to reach the engine-ready phase waits the bounded window instead of publishing a partial accessory set. A single `publishPromise` guard makes both paths idempotent.

The gate above is only sufficient once the engine has *started* its sources, and `onStart()` (step 7) can be more than `readyTimeoutMs` away from step 10: `mqtt.connect()` may burn its connect timeout and earlier plugins may burn the registry's per-plugin timeout. Without a phase signal the fallback would then fire while every source still reports `started: false`, satisfy the gate trivially, and publish a partial set that single-flight never corrects. The engine therefore exposes a `deviceSourcesStarted` promise on the context it gives every plugin, resolved immediately after `deviceSources.start()` and before automation discovery, and `HomekitService` waits on it (bounded by `readyTimeoutMs`) before publishing. The field is absent for standalone embedding, so that path is unchanged; the bound keeps a hung engine from leaving the bridge permanently dark.

### D3 — Refresh the accessory set immediately before publish

Just before `bridge.publish()`, call a new `DeviceCatalogSource.refresh()` that re-runs `devices.listVisible()` and adds every missing accessory. This is necessary because `AggregateDeviceSource.start()` subscribes to a source only after `source.start()` returns (`aggregate.ts:48-62`), so a notification emitted inside `StateDeviceSource.start()` would be lost. `refresh()` is also the seam that fixes the observed missing `state:alarm_mode`.

`refresh()` is additive only; it never removes.

### D4 — Disable unused AID/IID purging

Call `bridge.disableUnusedIDPurge()` right after `new Bridge(...)`, before the first `_assignIDs()`. hap-nodejs exposes this as public API (`Accessory.disableUnusedIDPurge`) and it turns off `shouldPurgeUnusedIDs`, so mappings survive any absence and are never recycled.

Alternatives:

- **Keep purge and re-add before every `_assignIDs`** — impossible to guarantee, because hap-nodejs calls `_assignIDs` from its own `/accessories` handler at controller-chosen times.
- **Persist the cache and restore per accessory** — redundant; the cache already persists, the purge is the destructive part.

Trade-off: `IdentifierCache.<MAC>.json` retains entries for every UUID ever seen. That is bounded by the number of distinct accessories the home has ever had, and current size (~75 KB / 65 accessories) is acceptable.

### D5 — Reconciliation becomes additive; removal becomes explicit

Replace `reconcileRemovals()` with `reconcileAdditions()`:

- `addOrUpdate` for every live visible descriptor.
- Re-add any tracked UUID missing from the live enumeration that is still catalogued and not expired.
- Remove only on `DeviceVisibility` hide (existing handler) or catalog retention pruning.

Rationale: a device missing from one authoritative `bridge/devices` payload (Z2M restart, re-interview, temporary MQTT gap) is indistinguishable from a permanent removal at that instant, and the cost of guessing wrong is the user's room/scenes. A stale accessory is recoverable; deleted HomeKit automations are not. This mirrors Homebridge's cached-accessory behaviour.

### D6 — Persist an accessory catalog beside the HAP storage

New module `services/homekit-accessory-catalog.ts`, file `<persistPath>/accessory-catalog.json`:

```ts
interface CatalogEntry {
  qualifiedId: string;
  source: string;        // DeviceDescriptor.source
  id: string;            // DeviceDescriptor.id
  displayName: string;
  capabilities: Capability[]; // enough to rebuild the HAP service set
  uuid: string;          // the UUID actually used when first bridged
  lastSeenAt: number;    // epoch ms
}
```

- Load with `readJsonWithBackup`, save with `writeJsonAtomically` (same durability semantics as the device registry), debounced ~1 s with `unref()`, flushed in `onStop()`.
- `createAccessoryFromDescriptor` gains an optional explicit UUID so a restored entry uses its persisted UUID rather than re-deriving from the seed. This freezes identity even if `uuidSeedFor` changes later; the characterisation test continues to pin the seeds for *new* devices.
- Persisting `capabilities` rather than a derived capability summary keeps a single capability vocabulary: restore and live paths call the same factory. Trade-off: a larger file (comparable to `device-registry.json`); accepted for correctness and one less place to drift.
- A capability fingerprint (`JSON.stringify(capabilities)`) guards a restore: when the live descriptor arrives with different capabilities, rebuild the accessory with the **same UUID** (so the AID is unchanged) instead of keeping stale services for the run.

### D7 — Prune only confirmed, aged-out entries at startup

After publication, drop catalog entries where **all** hold:

1. The entry's source is `available` in the current run,
2. That source reports `hasEnumerated`,
3. The qualified id is absent from total enumeration,
4. `now - lastSeenAt > accessoryRetentionDays` (default 30; `0` disables pruning).

Entries from unavailable sources are never pruned. Pruning runs at startup only, not during a run, so an in-run enumeration gap can never delete a catalog entry. Hidden devices are removed explicitly, not by retention.

### D8 — Diagnostics without touching the wire contract

Log at `onStart()`: absolute `persistPath`, HAP storage file presence (`AccessoryInfo.<MAC>.json`, `IdentifierCache.<MAC>.json`), and the paired-controller count read defensively from the AccessoryInfo JSON (diagnostic only; the PIN and keys are never logged). Log at publish: accessory count, restored-from-catalog count, the wait for the engine's device sources in ms, the enumeration wait in ms, and a warning naming any source still unenumerated when the timeout fires, plus a warning when publication proceeded before the engine started every device source. Warn when HAP storage is empty while the catalog is non-empty (non-durable persist path).

`HomekitStatus` and therefore `@ts-ha/shared`, the web UI, and the CLI are deliberately unchanged.

### D9 — Signatures and dependency direction

- `HomekitService` stays in `core` and continues to receive only `AggregateDeviceSource` + `DeviceVisibility`; the new catalog depends on `persistPath` and the factory, not on device-family services.
- `ServicePlugin`/`ServiceRegistry` additions are optional members on core-internal interfaces, so no existing plugin or custom service breaks.
- No `shared` contract changes; no `core ↔ web-ui` edge; no new runtime dependency (Node `fs`, existing hap-nodejs, existing JSON helpers).

## Risks / Trade-offs

- **Stale accessories accumulate** → retention pruning (30 days), explicit hide, and diagnostics; documented as an accepted trade-off versus losing HomeKit automations.
- **Catalog and live capabilities diverge** → capability fingerprint triggers a same-UUID rebuild; the catalog is rewritten on the next debounce.
- **Deferred publish delays mDNS availability** (up to `readyTimeoutMs` when Z2M is offline) → HomeKit controllers keep their records and show "No Response"; far less harmful than serving a partial accessory list. The default wait is short and the retained `bridge/devices` message usually arrives in well under a second.
- **Identifier cache growth** → bounded by distinct accessories ever seen; if it ever matters, an explicit purge path can be added later (D4 alternative).
- **Debounced catalog write lost on a hard kill** → affects only `lastSeenAt`/pruning, never bridged identity, because AIDs live in hap-nodejs storage and the UUID is derivable from the same stable seeds.
- **Two engine instances sharing a persist path** → out of scope (already requires unique `username`/port); the catalog is not concurrency-safe and must not be shared.

## Migration Plan

1. Ship D1–D5 first. On the next restart, Shelly accessories and state toggles are present at publication rather than added afterwards, and no mappings are purged. Existing AIDs are retained because seeds and the on-disk `IdentifierCache` are untouched; no re-pairing.
2. Ship D6–D7. The catalog is created from the live descriptor set on the first run and used from the next cold start. No operator action required beyond keeping `persistPath` on the durable volume.
3. Verification on the live cluster: restart the pod with the Home app connected; confirm `GET /api/homekit/status.accessoryCount` matches the supported visible device count before the first controller sync, watch `|nextAID` across two restarts to confirm it stops increasing, and confirm no accessory disappears from the Home app rooms.
4. Rollback: revert the code. Older builds ignore `accessory-catalog.json`; the HAP cache and pairing are unaffected.
