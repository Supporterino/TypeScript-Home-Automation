## Context

`AutomationManager` (`packages/core/src/automation-manager.ts`) currently records wired
triggers in six parallel maps: `mqttHandlers`, `stateHandlers`, `webhookPaths`,
`deviceStateHandlers`, `deviceJoinedHandlers`, and `deviceLeftHandlers`.
`wireAndStart()` builds six local arrays, registers each trigger, and stores all six
maps before calling `onStart()`. `unwireAndStop()` walks every map, calls the matching
release method, deletes all six entries, then calls `onStop()` best-effort (logging
`"Automation onStop failed"` and swallowing). `assertNoWebhookConflict()` builds a
path-to-owner map from `webhookPaths` and throws the existing error text on a clash.

Existing tests pin the behavior that must survive: exact handler identity passed to
`offDeviceStateChange`/`offDeviceAdded`/`offDeviceRemoved` and `mqtt.unsubscribe`,
`cron.removeByPrefix("my-auto:")` on `stopAll()`, cron id `"test:cron:0"`, rollback
invoking `onStop()` once, skipped-trigger warnings when `httpServer` or
`deviceRegistry` is null, and webhook conflict on `start()` leaving the existing route
intact and not re-registering it. The test mocks for cron (in both
`automation-manager.test.ts` and `device-triggers.test.ts`) only implement
`schedule`/`removeByPrefix` (plus `stopAll` in one), not `remove`.

## Decisions

### D1 — One `cleanups` map replaces all six fields

`private readonly cleanups: Map<Automation, (() => void)[]> = new Map();` is the only
teardown state. `wireAndStart()` creates a local `cleanups: (() => void)[] = []`, pushes
one closure per successful registration inside each trigger branch, and stores the array
with `this.cleanups.set(automation, cleanups)` before `await automation.onStart()`.
`unwireAndStop()` gets `this.cleanups.get(automation) ?? []`, runs each closure, calls
`this.cleanups.delete(automation)`, then runs the existing `onStop()` try/catch. Keeping
the store before `onStart()` preserves rollback: the catch calls `unwireAndStop()` and
rethrows. Entries are deleted on every unwire, so disable/enable cycles start fresh.

### D2 — Closures capture the exact handler and a non-null dependency

Each closure is pushed after its registration succeeds, closing over the same `handler`
function and arguments passed to the register call:
`() => this.mqtt.unsubscribe(topic, handler)`,
`() => this.stateManager.offChange(key, handler)`,
`() => httpServer.removeWebhook(path)`, and
`() => registry.offDeviceStateChange(friendlyName, handler)` / `offDeviceAdded(handler)`
/ `offDeviceRemoved(handler)`.

Inside the existing null guards, capture the dependency in a local `const`
(`const httpServer = this.httpServer;`, `const deviceRegistry = this.deviceRegistry;`)
and use it for both registration and cleanup, so the closure never touches a nullable
field and TypeScript narrows without assertions. Skipped-trigger branches `continue`
before any push, so they add no cleanup and keep their warning text unchanged.

### D3 — Cron cleanup keeps `removeByPrefix`, not `remove(jobId)`

The request mentions pushing `this.cron.remove(jobId)`, but the fake `CronScheduler`
objects in the existing tests (`automation-manager.test.ts`, `device-triggers.test.ts`)
do not implement `remove`, and `automation-manager.test.ts` asserts
`removeByPrefix("my-auto:")` on `stopAll()`. Since the acceptance criteria require
existing lifecycle tests to pass unchanged, each cron registration's cleanup closure
calls `this.cron.removeByPrefix(`${automation.name}:`)` (idempotent on repeated calls),
while the scheduled id stays `${automation.name}:cron:${i}`. Using `remove(jobId)` would
require changing the existing test doubles and assertions, which is outside the
requested behavior-preserving refactor.

### D4 — Webhook conflicts scan active records, inert without HTTP

`assertNoWebhookConflict(automation)` returns immediately when `this.httpServer` is
null. This preserves the old behavior where `webhookPaths` stayed empty because every
webhook trigger was skipped with a warning; without the guard, cached triggers on active
records would invent claims for routes that were never registered. When the server is
present, it iterates `this.records`, skips records with `instance === null` and records
named `automation.name`, scans `record.triggers` for `type === "webhook"`, and maps
`trigger.path` to `record.name`. The conflict error string is unchanged:
`Cannot start automation "${automation.name}": webhook path "${trigger.path}" is already claimed by automation "${owner}"`.
Rejected: keeping a derived path map as a field (reintroduces state that can drift);
scanning stopped records (would wrongly block a freed path).

### D5 — Teardown order and observable behavior

Cleanups run in registration order (the order closures were pushed), rather than the old
type-grouped order (MQTT, state, webhooks, device state/joined/left, cron). The
constraints only require all cleanups before `onStop()`, and no test asserts cross-type
order; per-automation release calls and exact arguments are identical. `onStop()` remains
called once per unwire after all releases, with errors logged and swallowed. Public
methods, exports, log lines, and warning/error text do not change.

### D6 — Tests

Add `packages/core/tests/automation-manager-teardown.test.ts` without touching existing
test files. It:

1. Reads `packages/core/src/automation-manager.ts` and asserts none of the six old map
   field names occur and that `cleanups` is declared.
2. Registers an automation with all trigger types against mock MQTT, cron, state, HTTP
   server, and device registry, records call order, then stops it and asserts each
   release method receives the same registration arguments/handler identity and runs
   before `onStop()`.
3. Registers an automation with only skipped webhook/device triggers with null
   dependencies and asserts warnings are skipped without release calls.
4. Exercises the active-record webhook conflict (active owner blocks `start()` with the
   exact message; a disabled record does not claim a path) and the HTTP-disabled
   no-conflict path.

Existing `automation-manager.test.ts`, `device-triggers.test.ts`, and `engine.test.ts`
remain unchanged and are the regression proof.

## Contract Changes

None. No `@ts-ha/shared` declaration, `scripts/contract-inventory.json` entry, export
barrel change, dependency-direction edge, dependency, config/env option, or on-disk
format changes.

## Risks / Trade-offs

- **Request wording vs. existing tests for cron** → D3 keeps `removeByPrefix` rather
  than `remove(jobId)` because the existing mocks only implement `removeByPrefix` and
  assert it. If a reviewer insists on `remove(jobId)`, the existing tests must change,
  which conflicts with the acceptance criteria; recorded here rather than silently
  diverging.
- **Cross-type teardown order changes** → Cleanups now run in trigger declaration order
  rather than grouped by trigger type. No existing test or spec requires cross-type
  ordering; `onStop()` still runs strictly after every cleanup.
- **Conflict check relies on cached triggers** → Active records hold their declared
  triggers across disable/enable; with the HTTP server present these match what was
  registered. The `httpServer === null` early return prevents ignored webhooks from
  claiming paths.
- **New source-inspection test** → The check for absent field names is internal-shape
  sensitive; it is intentionally a small source scan rather than behavior coupling.

## Migration Plan

None. This is a behavior-preserving internal refactor; rollback is a code revert. No
data, config, or API migration.

## Open Questions

None.
