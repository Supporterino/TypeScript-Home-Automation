## 1. AutomationManager

- [ ] 1.1 In `packages/core/src/automation-manager.ts`, delete the six private maps (`mqttHandlers`, `stateHandlers`, `webhookPaths`, `deviceStateHandlers`, `deviceJoinedHandlers`, `deviceLeftHandlers`) and add `private readonly cleanups: Map<Automation, (() => void)[]> = new Map()`. Rewrite `wireAndStart()` to build a local `cleanups` array and push one closure per successful registration using the exact registered arguments/handler: `this.mqtt.unsubscribe(topic, handler)`, `this.cron.removeByPrefix(`${automation.name}:`)` (keeping job id `${automation.name}:cron:${i}`), `this.stateManager.offChange(key, handler)`, capture `const httpServer = this.httpServer` inside its guard and push `() => httpServer.removeWebhook(path)`, and capture `const registry = this.deviceRegistry` inside its guard and push the three `registry.offDeviceStateChange(friendlyName, handler)` / `offDeviceAdded(handler)` / `offDeviceRemoved(handler)` closures. Store `this.cleanups.set(automation, cleanups)` before `onStart()`; skipped triggers push nothing and keep their warning text. Rewrite `unwireAndStop()` to run every stored closure, delete the map entry, then keep the existing best-effort `onStop()` call/log. Rewrite `assertNoWebhookConflict()` to return early when `this.httpServer` is null and otherwise scan records with `instance !== null` and name !== `automation.name`, scanning their cached `triggers` for `type === "webhook"`, preserving the exact error message. Keep all public methods/exports, imports, log lines, and formatting unchanged. Verify with `bun test packages/core/tests/automation-manager.test.ts packages/core/tests/device-triggers.test.ts --conditions=development` and `bun run typecheck`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/automation-manager.ts

## 2. Tests and release

- [ ] 2.1 Add `packages/core/tests/automation-manager-teardown.test.ts` using `bun:test`, a silent pino logger, and mock dependencies. Include: a source scan of `packages/core/src/automation-manager.ts` asserting none of the six old map field names occur and `cleanups` is declared; a runtime test registering an automation with mqtt, cron, state, webhook, device_state, device_joined, and device_left triggers and stopping it, asserting each release method is called with the exact registered handler/arguments identity and occurs before `onStop()`; a test with `httpServer = null` and `deviceRegistry = null` asserting skipped triggers add no cleanup and stopAll performs no release calls; a webhook conflict test proving an active record blocks `start()` with the existing error text while a stopped record does not claim a path; and a null-httpServer test proving identical declared webhook paths raise no conflict error. Do not modify existing test files. Verify with `bun test packages/core/tests/automation-manager-teardown.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/tests/automation-manager-teardown.test.ts

- [ ] 2.2 Add a patch Changeset for `@ts-ha/core` describing the single per-automation cleanup list replacing the six teardown maps, confirming no public API, behavior, configuration, contract, or dependency change, and listing only `@ts-ha/core`.
  - repo: ts-ha
  - deps: 1.1, 2.1
  - touches: .changeset/*.md

## 3. Verification

- [ ] 3.1 Run `bun test packages/core/tests/automation-manager.test.ts packages/core/tests/device-triggers.test.ts packages/core/tests/engine.test.ts packages/core/tests/automation-manager-teardown.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test`. Confirm `packages/core/src/automation-manager.ts` declares no `mqttHandlers`, `stateHandlers`, `webhookPaths`, `deviceStateHandlers`, `deviceJoinedHandlers`, or `deviceLeftHandlers`, the public methods/exports and `packages/core/src/index.ts` are unchanged, cron ids and warning/error text are unchanged, and `scripts/contract-inventory.json` is untouched. Fix only regressions inside the touched files.
  - repo: ts-ha
  - deps: 1.1, 2.1, 2.2
  - touches: packages/core/src/automation-manager.ts, packages/core/tests/automation-manager-teardown.test.ts, .changeset/*.md
