## Why

`AutomationManager` keeps six parallel `Map<Automation, …>` fields to remember each
automation's MQTT handlers, state listeners, webhook paths, and three kinds of device
listeners. `unwireAndStop()` walks all six maps, and adding a trigger type means editing
the fields, the wiring branch, the teardown walk, and the webhook conflict check. One
list of cleanup closures per automation removes roughly 70 lines and makes every new
trigger type a single push next to its registration.

## What Changes

- In `packages/core/src/automation-manager.ts`, replace `mqttHandlers`, `stateHandlers`,
  `webhookPaths`, `deviceStateHandlers`, `deviceJoinedHandlers`, and
  `deviceLeftHandlers` with one `private readonly cleanups: Map<Automation, (() => void)[]>`
  field.
- In `wireAndStart()`, build a local `cleanups` array and push one closure per successful
  registration: MQTT `unsubscribe(topic, handler)`, cron removal for the automation
  (preserving `removeByPrefix(`${automation.name}:`)`), state `offChange(key, handler)`,
  webhook `removeWebhook(path)` on a captured non-null `httpServer`, and the three
  `DeviceRegistry` `off*` calls on a captured non-null registry with the same handler
  identities. Store the array before `onStart()`; skipped triggers push nothing.
- In `unwireAndStop()`, run every stored closure, delete the automation's entry, then
  keep the existing best-effort `onStop()` call and error log.
- In `assertNoWebhookConflict()`, derive claimed webhook paths from active records
  (`record.instance !== null`, excluding the automation being started) by scanning their
  cached `triggers`, instead of reading a path map. Keep the error text exact and treat
  conflict checking as a no-op when the HTTP server is absent, matching the old empty
  map.
- Keep the cron job id format `${automation.name}:cron:${i}`, the skipped-trigger
  warnings, every existing log line, and the class's public methods and exports
  unchanged.
- Add `packages/core/tests/automation-manager-teardown.test.ts` proving the old maps are
  absent, every trigger type releases the exact registration it made, cleanup runs before
  `onStop()`, skipped triggers add no cleanup, and webhook conflicts come from active
  records.
- Add a patch Changeset for `@ts-ha/core`.

## Capabilities

### New Capabilities

- `trigger-teardown`: one per-automation cleanup list in `AutomationManager` that
  records each wired trigger's release as a closure and runs them all before `onStop()`,
  preserving trigger teardown behavior across disable, rollback, and shutdown.

### Modified Capabilities

- None. Trigger wiring, teardown collaborator calls, webhook conflict detection, cron id
  format, warnings, error text, and public API stay as currently specified; the existing
  `automations`, `scheduling`, `http-server`, and `device-registry` behavior is
  preserved.

## Impact

- Repo: `ts-ha`.
- Code: `packages/core/src/automation-manager.ts` only.
- Tests: new `packages/core/tests/automation-manager-teardown.test.ts`; existing
  `packages/core/tests/automation-manager.test.ts`,
  `packages/core/tests/device-triggers.test.ts`, and
  `packages/core/tests/engine.test.ts` must pass unchanged.
- Release: patch Changeset for `@ts-ha/core`.
- APIs/contracts/data: no public API change, no `@ts-ha/shared` contract change, no
  `scripts/contract-inventory.json` entry, no dependency-direction edge, no new
  dependency, no config/env change, and no data migration.
