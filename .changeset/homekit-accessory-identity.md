---
"@ts-ha/core": minor
---

Publish the HomeKit bridge only once the engine's device surface has enumerated,
and keep every bridged accessory's identity across restarts, absences, and cold
starts.

**Publication is deferred and gated.** `ServicePlugin` gains an optional
`onEngineReady()` hook, which `ServiceRegistry` invokes after device sources have
started and automations have registered, with the same per-plugin timeout, child
logger, and error isolation as `onStart()`. `HomekitService.onStart()` now only
prepares: it loads the accessory catalog, creates the bridge, disables unused
AID/IID purging, seeds catalogued accessories, adds the visible devices, and
starts the accessory source. `onEngineReady()` returns immediately and publishes
in the background, polling until every available, started device source reports
`hasEnumerated` — bounded by `readyTimeoutMs` (default 20 s) — and re-enumerating
visible devices immediately before `bridge.publish()` so devices populated inside
a source's `start()` are present. When the bound expires the bridge publishes
anyway and a warning names the sources still pending. A single-flight guard makes
the engine-ready and fallback paths publish exactly once, and an `unref()`'d
timer still publishes a standalone service that never receives the hook. A failed
publication stops the sources it started and leaves `running` false; it never
fails the engine, because engine readiness is never gated on HomeKit.

**Accessory identity is durable.** The UUID an accessory was first created with is
recorded in a new `accessory-catalog.json` inside `persistPath` — qualified id,
source, device id, display name, the capabilities needed to rebuild the accessory,
the UUID, and `lastSeenAt` — written atomically (temp file, `fsync`, `.bak`,
rename), debounced, and flushed on shutdown, and restored before publication so a
cold start with no live enumeration still advertises the same accessory set.
Unused AID/IID purging is disabled, so a mapping is never recycled to a different
accessory while it is absent; a restored or reappearing device reuses its
persisted UUID, and a capability change rebuilds the accessory with the same UUID.
Reconciliation is additive: an absent device keeps its accessory with last-known
state, and removal is explicit — a `DeviceVisibility` hide (which also drops the
catalog entry) or retention pruning once the owning source has enumerated and the
device has been absent past `accessoryRetentionDays` (default 30; `0` disables
pruning). Entries from an unavailable source are never pruned. The catalog is
created on the first run of the new build, so upgrade while every device source is
healthy: that run bridges the full set and writes `accessory-catalog.json`, and
cold starts from the next one are restored from it.

**This is a behavioural change, not a wire-level one.** `HomekitStatus`, the HTTP
API, the pairing PIN, port, `username`, and the persisted HAP pairing are
unchanged — no re-pairing and no configuration migration. A device that
disappears no longer has its accessory removed from the bridge as a side effect of
one enumeration; it stays bridged with its last-known state until it is hidden or
aged out, replacing the documented "device disappears → accessory removed"
behaviour.
