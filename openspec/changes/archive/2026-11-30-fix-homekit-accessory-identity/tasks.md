## 1. Engine-ready lifecycle hook

- [x] 1.1 Add an optional `onEngineReady?(context: CoreContext): Promise<void>` to `ServicePlugin` in `packages/core/src/services/service-plugin.ts`, documented as a prompt-return hook that runs after device sources start and automations register; verify `bun run typecheck` accepts existing plugins unchanged
- [x] 1.2 Add `notifyEngineReady(context)` to `ServiceRegistry` in `packages/core/src/services/service-registry.ts`, reusing the per-plugin timeout, child logger, and error isolation of `startAll`; verify with new unit tests in `packages/core/tests/service-registry.test.ts`
- [x] 1.3 Test the new registry phase: hook called exactly once, plugins without the hook skipped, timeout logged without failing, child logger passed; verify `bun test packages/core/tests/service-registry.test.ts --conditions=development`
- [x] 1.4 Call `serviceRegistry.notifyEngineReady(coreCtx)` in `engine.start()` after `manager.discoverAndRegister()` and before `started = true`; verify a startup-order test asserts the hook sees started sources and registered automations
- [x] 1.5 Test that a rejecting/timing-out `onEngineReady` is logged and leaves the engine started; verify `bun test packages/core/tests/engine.test.ts --conditions=development`

## 2. Deferred HomeKit publication

- [x] 2.1 Add `readyTimeoutMs` (default 20000) and `accessoryRetentionDays` (default 30) to `HomekitServiceOptions`; verify the defaults with a unit test on `getStatus()`/option resolution
- [x] 2.2 Split `HomekitService.onStart()` into preparation (crypto polyfill, HAP storage path, bridge, sources started, purge disabled) and a guarded `publishWhenReady()`; `onStart` must not call `bridge.publish()`; verify `packages/core/tests/homekit-service.test.ts`
- [x] 2.3 Implement `onEngineReady()` to schedule `publishWhenReady()` without awaiting enumeration, plus an `unref()`'d fallback timer for standalone use and a single-flight publish guard; verify both paths publish exactly once in tests
- [x] 2.4 Implement the enumeration wait over `devices.sources()` (poll every 100 ms until every available, started source has `hasEnumerated` or `readyTimeoutMs` elapses) and emit the timeout warning naming pending sources; verify with mocked sources in `packages/core/tests/homekit-service.test.ts`
- [x] 2.5 Add `DeviceCatalogSource.refresh()` that re-enumerates `listVisible()` and adds missing accessories, call it immediately before `bridge.publish()`, and test that a device populated only during source `start()` (never notified) is present at publish
- [x] 2.6 Update existing HomeKit service tests for deferred publication and publish-failure teardown; verify `bun test packages/core/tests/homekit-service.test.ts --conditions=development`
- [x] 2.7 Add a `deviceSourcesStarted` signal to `CoreContext`, resolved by `engine.start()` immediately after `deviceSources.start()` and before automation discovery, and have publication await it (bounded by `readyTimeoutMs`) so the standalone fallback cannot fire before the engine has started its device sources; verify the engine ordering test and the HomeKit fallback tests

## 3. Remove destructive identity churn

- [x] 3.1 Call `bridge.disableUnusedIDPurge()` immediately after creating the bridge; verify with a test asserting the bridge's purge flag is disabled before publication
- [x] 3.2 Replace `DeviceCatalogSource.reconcileRemovals()` with additive reconciliation: never remove on absence, re-add tracked accessories that reappear, keep explicit removal on `DeviceVisibility` hide; verify in `packages/core/tests/device-catalog-source.test.ts` (create if absent)
- [x] 3.3 Add a regression test that bridges an accessory, removes it from the live enumeration, and re-adds it, asserting the same UUID and AID (use a real `IdentifierCache`/`Bridge` with purge disabled, no network publish); verify `bun test --conditions=development --filter "AID"`
- [x] 3.4 Update any existing tests or fixtures that assert removal on device disappearance; verify the full `packages/core` test suite stays green

## 4. Persisted accessory catalog

- [x] 4.1 Add `packages/core/src/services/homekit-accessory-catalog.ts` with the `CatalogEntry` schema, `load()` via `readJsonWithBackup`, atomic debounced `save()` via `writeJsonAtomically`, and `flush()`; verify with round-trip and corrupt-file fallback tests
- [x] 4.2 Implement `record(descriptor, uuid)`, `touch(qualifiedId)`, `remove(qualifiedId)`, and `prune({ sources, now, retentionDays })` with the source-enumerated and unavailable-source rules; verify unit tests for pruning and retention
- [x] 4.3 Allow an explicit UUID in `createAccessoryFromDescriptor` (optional additive parameter) and test that a restored UUID overrides the derived seed
- [x] 4.4 Seed `DeviceCatalogSource` from the catalog before live enumeration, reconcile restored entries against live descriptors, and rebuild an accessory with the same UUID when its persisted capability fingerprint differs; verify with a cold-start test where device sources yield nothing
- [x] 4.5 Wire the catalog into `HomekitService`: load in preparation, record/update on device changes, prune after publication, flush in `onStop()`; verify `homekit-service.test.ts` covers restore-before-publish and stop-flush
- [x] 4.6 Verify a full cold start with an empty device registry and an empty live enumeration still publishes the catalogued accessory set within `readyTimeoutMs`

## 5. Startup diagnostics

- [x] 5.1 Log the absolute `persistPath`, `AccessoryInfo`/`IdentifierCache` file presence, and paired-controller count (never the PIN or keys) at startup; verify with a pino-mock log assertion
- [x] 5.2 Log publication diagnostics: accessory count, catalog-restored count, enumeration wait duration, and pending sources on timeout; verify log fields in tests
- [x] 5.3 Warn when HAP storage is empty while the catalog is non-empty; verify the warning is emitted at the correct absolute path

## 6. Documentation and release notes

- [x] 6.1 Update `docs/services/homekit.md`: startup/publication semantics, identity guarantees, dynamic-device behaviour (no removal on absence; hide to remove), readiness and retention options, persistence checklist, and troubleshooting via the new diagnostics
- [x] 6.2 Add a `persistPath` durability note to `docs/deployment.md` production checklist; verify docs links resolve (no broken anchors)
- [x] 6.3 Add a Changeset for `@ts-ha/core` (minor) describing the deferred publication, identity guarantees, catalog persistence, and the removal-behaviour change; verify with `bunx changeset status` (never `bun run version`, which performs a real version bump and deletes the changeset; Changesets has no dry-run for it)
- [x] 6.4 Run `openspec validate fix-homekit-accessory-identity --strict` and fix any delta-spec formatting or scenario issues

## 7. Verification gate

- [x] 7.1 Run `bun run typecheck` (all packages plus `docs/examples`) and confirm it passes
- [x] 7.2 Run `bun run check` (Biome + `guard-contracts` + `guard-deps`) and confirm it passes with no source-level suppressions
- [x] 7.3 Run `bun run test` for the whole workspace and confirm it passes
- [x] 7.4 Run `bun run build` and confirm the workspace builds in dependency order
- [ ] 7.5 Manual verification on the live cluster: restart the pod with the Home app connected, confirm `/api/homekit/status.accessoryCount` matches the supported visible device count before the first controller sync, confirm `|nextAID` in `IdentifierCache.<MAC>.json` does not increase across two restarts, and confirm no accessory leaves its room in the Home app; record the observed values on the change
