## 1. Core glue

- [x] 1.1 Trim comments in `engine.ts`, `engine-wiring.ts`, `config.ts`, `index.ts`, and `chacha.d.ts`: remove restating/history comments and all section banners; keep engine shutdown ordering, engine-wiring dependency order and MQTT-before-device-sources notes, config credential notes, and exported JSDoc at one or two sentences with `@throws`/`@deprecated` markers. Do not add forbidden tokens: `index.ts` none of `engine-wiring`, `buildEngineWiring`, `wireStateEvents`, `state-events`; `engine-wiring.ts` none of `AUTOMATION_ENABLED_PREFIX`, `ROOM_PREFIX`, `ROOM_ASSIGNMENT_PREFIX`, `WALL_PREFIX`, `isReservedStateKey`, `onAnyChange` and preserve construction marker order; `engine.ts` none of `wireStateEvents`, the prefix/reserved symbols, `resolveService`, `WELL_KNOWN`, or the `new <Component>` strings listed in `engine-wiring.test.ts`. Verify with `bun test packages/core/tests/engine-wiring.test.ts packages/core/tests/state-events.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/engine.ts, packages/core/src/engine-wiring.ts, packages/core/src/config.ts, packages/core/src/index.ts, packages/core/src/chacha.d.ts

- [x] 1.2 Trim comments in `automation.ts`, `automation-manager.ts`, `room-manager.ts`, `wall-manager.ts`, and `device-visibility.ts`: remove restating/history comments and section banners (including `automation-manager.ts`), compress exported JSDoc to one or two sentences, and keep state-key/namespace, intervention/ordering, and persistence notes in at most two lines. Verify with `bun test packages/core/tests/automation-manager.test.ts packages/core/tests/room-manager.test.ts packages/core/tests/device-visibility.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/automation.ts, packages/core/src/automation-manager.ts, packages/core/src/room-manager.ts, packages/core/src/wall-manager.ts, packages/core/src/device-visibility.ts

## 2. HTTP layer

- [x] 2.1 Trim comments in `http/http-server.ts` and `http/event-stream.ts`: remove every banner and duplicated/restating comment, keep the unauthenticated health/webhook-then-auth order, `deliveryLogger` stdout-only rule, `@internal` markers, and the event-stream drain/ordering and delivery-path-logging notes in at most two lines; keep the `biome-ignore lint/suspicious/noExplicitAny` immediately above `isAuthorized`. Do not add code tokens or lines inside `buildApp()`; the exact counts for `await this.readJsonBody(c)`, `c.req.json()`, `"Invalid JSON body"`, and `process.env.TZ ?? null` and the under-100-line `buildApp` limit must hold. Verify with `bun test packages/core/tests/http-server-structure.test.ts packages/core/tests/event-stream.test.ts --conditions=development` (or the event-stream suite name present in `packages/core/tests`).
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/http/http-server.ts, packages/core/src/http/event-stream.ts

- [x] 2.2 Trim comments in `http/http-client.ts`, `http/cached-json-client.ts`, and `http/utils.ts`: remove `// ----- ... -----` banners and restating comments, keep the sensitive query-parameter masking list, credential-token segment masking why note, cache-key-never-logged note, and cached-json-client insertion-order eviction why note in one or two lines; compress exported JSDoc to one or two sentences. Verify with `bun test packages/core/tests/http-client.test.ts packages/core/tests/cached-json-client.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/http/http-client.ts, packages/core/src/http/cached-json-client.ts, packages/core/src/http/utils.ts

## 3. Services

- [x] 3.1 Trim comments in `services/homekit-service.ts`: remove banners, duplicated/restating comments, and the long inline block before the readiness timer (compress to at most two lines); keep the PIN/pairing-keys-never-logged rule, username/`persistPath` identity seed, flush-before-teardown and identity-durability invariants, diagnostics redaction, the absolute `persistPath` node-persist workaround, and `@internal`/`@default`/`@deprecated`/`@example` markers; compress exported option fields to one description line each with compact retained tags. Verify with `bun test packages/core/tests/homekit-service.test.ts packages/core/tests/homekit-identity.test.ts --conditions=development` (plus any other homekit-service suites present).
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/services/homekit-service.ts

- [x] 3.2 Trim comments in `services/homekit-accessory-catalog.ts`, `services/homekit-accessory-factory.ts`, and `services/homekit-descriptor-factory.ts`: remove banners and duplicate JSDoc, keep frozen catalog UUIDs and deterministic duplicate handling, UUID seed derivation and `explicitUuid`, catalog persistence/durability notes, and exported JSDoc at one or two sentences. Do not introduce `flushTimer`, `saveChain`, `scheduleFlush`, `performSave`, `performWrite`, `write(`, or the removed validator names (`isPersistedCapability`, `isOnOffValue`, `isCapabilityValueType`, `CAPABILITY_VALUE_TYPES`) in comments. Verify with `bun test packages/core/tests/homekit-accessory-catalog.test.ts packages/core/tests/homekit-descriptor-factory.test.ts --conditions=development` and any factory/catalog suites present.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/services/homekit-accessory-catalog.ts, packages/core/src/services/homekit-accessory-factory.ts, packages/core/src/services/homekit-descriptor-factory.ts

- [x] 3.3 Trim comments in `services/homekit-crypto-polyfill.ts`, `services/homekit-sources/device-catalog-source.ts`, and `services/homekit-sources/accessory-source.ts`: keep the `/// <reference path="../chacha.d.ts" />` directive and one-line Bun `chacha20-poly1305` polyfill workaround; remove the banner in `device-catalog-source.ts`; keep additive-only catalog, hidden-device skip, stable UUID, and catalog exception-handling notes in at most two lines; compress exported JSDoc. Verify with `bun test packages/core/tests/device-catalog-source.test.ts --conditions=development` and the relevant homekit source suites.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/services/homekit-crypto-polyfill.ts, packages/core/src/services/homekit-sources/device-catalog-source.ts, packages/core/src/services/homekit-sources/accessory-source.ts

- [x] 3.4 Trim comments in `services/shelly-service.ts`, `services/nanoleaf-service.ts`, `services/ntfy-notification-service.ts`, `services/open-meteo-service.ts`, and `services/openweathermap-service.ts`: remove all banners and restating/duplicate comments, keep `@internal` on `shelly-service.ts` and credential/log-redaction notes, and compress exported JSDoc to one or two sentences. Do not add `cacheTtlMs`, `fetchedAt`, `fetchData`, `fetchOneCall`, `this.cache`, or cache declarations in comments in the weather service files. Verify with `bun test packages/core/tests/weather-services.test.ts packages/core/tests/shelly-service.test.ts packages/core/tests/nanoleaf-service.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/services/shelly-service.ts, packages/core/src/services/nanoleaf-service.ts, packages/core/src/services/ntfy-notification-service.ts, packages/core/src/services/open-meteo-service.ts, packages/core/src/services/openweathermap-service.ts

- [x] 3.5 Trim comments in `services/prometheus-metrics-service.ts`, `services/capability-detection.ts`, `services/service-plugin.ts`, and `services/service-registry.ts`: remove all banners and restating comments, keep service-registry insertion-order start and LIFO stop invariants and the service-plugin lifecycle contract, preserve `@throws` markers, and compress exported JSDoc to one or two sentences. Verify with `bun test packages/core/tests/service-registry.test.ts --conditions=development` and any capability/service-plugin suites present.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/services/prometheus-metrics-service.ts, packages/core/src/services/capability-detection.ts, packages/core/src/services/service-plugin.ts, packages/core/src/services/service-registry.ts

## 4. State, events, logging, observability, scheduling

- [x] 4.1 Trim comments in `state/state-manager.ts` and `state/json-persistence.ts`: remove all banners and restating comments; keep write-behind/coalesced, serialized-save, atomic-write/backup durability, and reserved-namespace rejection invariants and `@throws` docs in at most two lines each; compress exported JSDoc. Do not add `flushTimer`, `saveChain`, `scheduleFlush`, `performSave`, `readJsonWithBackup`, or `writeJsonAtomically` to `state-manager.ts`. Verify with `bun test packages/core/tests/state-manager.test.ts packages/core/tests/state-manager-persistence.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/state/state-manager.ts, packages/core/src/state/json-persistence.ts

- [x] 4.2 Trim comments in `events/event-bus.ts`, `events/state-events.ts`, `logging/log-buffer.ts`, `scheduling/cron-scheduler.ts`, and `observability/execution-context.ts`, `observability/execution-recorder.ts`, `observability/state-write-attribution.ts`: remove the duplicate JSDoc/inline routing rule in `state-events.ts` (keep one compressed statement), remove restating comments and banners, keep the logging-cycle why note, and keep `@internal` markers on `log-buffer`, `cron-scheduler`, and `execution-context`; compress exported JSDoc. Verify with `bun test packages/core/tests/state-events.test.ts packages/core/tests/event-bus.test.ts packages/core/tests/log-buffer.test.ts packages/core/tests/cron-scheduler.test.ts --conditions=development` and any observability suites present.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/events/event-bus.ts, packages/core/src/events/state-events.ts, packages/core/src/logging/log-buffer.ts, packages/core/src/scheduling/cron-scheduler.ts, packages/core/src/observability/execution-context.ts, packages/core/src/observability/execution-recorder.ts, packages/core/src/observability/state-write-attribution.ts

## 5. Device sources

- [x] 5.1 Trim comments in `device-sources/device-source.ts`, `device-sources/aggregate.ts`, `device-sources/device-state-store.ts`, `device-sources/device-event-bridge.ts`, `device-sources/qualified-id.ts`, and `device-sources/command-validation.ts`: remove banners and duplicate JSDoc, keep the `hasEnumerated` pruning guard why note, the "Stamped by AggregateDeviceSource" notes, device-state-store durability/flush invariants, and `@throws` on `qualified-id.ts`; compress exported JSDoc and interface fields to one description line. Do not add `flushTimer`, `saveChain`, `scheduleFlush`, or `performSave` to `device-state-store.ts`. Verify with the relevant `device-source-aggregate`, `device-state-store`, `device-state-store-persistence`, `device-event-bridge`, and `qualified-id` suites.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/device-sources/device-source.ts, packages/core/src/device-sources/aggregate.ts, packages/core/src/device-sources/device-state-store.ts, packages/core/src/device-sources/device-event-bridge.ts, packages/core/src/device-sources/qualified-id.ts, packages/core/src/device-sources/command-validation.ts

- [x] 5.2 Trim comments in `device-sources/state-source.ts`, `device-sources/zigbee-source.ts`, `device-sources/zigbee-group-source.ts`, `device-sources/shelly-capabilities.ts`, and `device-sources/nanoleaf-source.ts`: remove all banners and restating/duplicate comments, keep the stamped notes, identity and source-availability constraints, and compress exported JSDoc. Verify with the relevant source suites (`device-source-zigbee-group`, `shelly-capabilities`, `nanoleaf-source`, state-source).
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/device-sources/state-source.ts, packages/core/src/device-sources/zigbee-source.ts, packages/core/src/device-sources/zigbee-group-source.ts, packages/core/src/device-sources/shelly-capabilities.ts, packages/core/src/device-sources/nanoleaf-source.ts

- [x] 5.3 Trim comments in `device-sources/shelly-source.ts`: remove all banners and restating/duplicate comments, keep the stamped note, channel/device identity constraints, polling/ordering invariants, and compress exported JSDoc and interface fields. Verify with `bun test packages/core/tests/shelly-source.test.ts --conditions=development` (and the Shelly source suites present).
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/device-sources/shelly-source.ts

## 6. MQTT, Zigbee, energy, devices

- [x] 6.1 Trim comments in `mqtt/mqtt-service.ts`, `mqtt/mqtt-utils.ts`, `zigbee/device-registry.ts`, and `zigbee/z2m-mapper.ts`: remove the mqtt-service banner and restating comments, keep z2m topic/prefix, reconnect/resubscribe, and lazy-parse notes, registry persistence/durability notes, and compress exported JSDoc. In `device-registry.ts` do not add `readJsonWithBackup`, `writeJsonAtomically`, `mkdir`, `dirname`, `scheduleSave`, `flush(`, `flushTimer`, `saveChain`, `scheduleFlush`, or `performSave`. Verify with `bun test packages/core/tests/mqtt-service.test.ts packages/core/tests/device-registry.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/mqtt/mqtt-service.ts, packages/core/src/mqtt/mqtt-utils.ts, packages/core/src/zigbee/device-registry.ts, packages/core/src/zigbee/z2m-mapper.ts

- [x] 6.2 Trim comments in `energy/energy-aggregator.ts` and `devices/aqara-h1-automation.ts`, `devices/ikea-styrbar-automation.ts`, `devices/ikea-rodret-automation.ts`: remove banners, deduplicate the repeated button-handler JSDoc stubs, and compress exported JSDoc; keep the nested-features lookup why line in `energy-aggregator.ts` and any device button semantics notes in one or two lines. Verify with `bun test packages/core/tests/energy-aggregator.test.ts packages/core/tests/device-automations.test.ts --conditions=development` (or the device automation suite names present).
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/energy/energy-aggregator.ts, packages/core/src/devices/aqara-h1-automation.ts, packages/core/src/devices/ikea-styrbar-automation.ts, packages/core/src/devices/ikea-rodret-automation.ts

## 7. Release and verification

- [x] 7.1 Add a patch Changeset for `@ts-ha/core` describing the comment-only cleanup and confirming no executable code, API, or behaviour change; list only `@ts-ha/core`.
  - repo: ts-ha
  - deps: none
  - touches: .changeset/*.md

- [x] 7.2 Run the source-inspecting suites (`http-server-structure`, `engine-wiring`, `state-events`, `state-manager-persistence`, `device-state-store-persistence`, `device-registry`, `homekit-accessory-catalog`, `weather-services`) and `bun run typecheck && bun run check:ci && bun run test`; review `git diff -- packages/core/src` to confirm the change is comment-only, no comment block exceeds four lines, no section banners or duplicate JSDoc/inline pairs remain (including `state-events.ts`), security/ordering/identity invariants and markers survive in at most two lines each, and no test or out-of-scope file changed except the Changeset; fix any remaining comment-only gap in `packages/core/src`.
  - repo: ts-ha
  - deps: 1.1, 1.2, 2.1, 2.2, 3.1, 3.2, 3.3, 3.4, 3.5, 4.1, 4.2, 5.1, 5.2, 5.3, 6.1, 6.2, 7.1
  - touches: packages/core/src/**/*.ts, .changeset/*.md
