## 1. Cached JSON client

- [ ] 1.1 Add `packages/core/src/http/cached-json-client.ts` exporting `CachedJsonClient`, constructed as `(http: HttpClient, logger: Logger, providerLabel: string, ttlMs = 5 * 60 * 1000)`, with `get<T>(key: string, url: string, logFields?: Record<string, unknown>): Promise<T>`. Keep a per-instance `Map<string, { data: unknown; fetchedAt: number }>`; on a hit inside the TTL return the stored data without calling `http.get`, otherwise delete the expired entry, call `http.get<T>(url)`, and store `response.data`. On `!response.ok`, log at error level with `{ provider: providerLabel, status: response.status }` and throw `` new Error(`${providerLabel} API error: HTTP ${response.status}`) `` before any cache write. Log hit/miss at debug with `{ ...logFields, provider: providerLabel }`; never log the URL or the cache key. Use `.js` relative imports, call only `http.get`, and do not export the class from `packages/core/src/index.ts`. Verify with `bun run typecheck`.
  - repo: ts-ha
  - deps: none
  - touches: packages/core/src/http/cached-json-client.ts

- [ ] 1.2 Add `packages/core/tests/cached-json-client.test.ts` using `bun:test`, a mocked `Logger` (a silent pino logger is fine for the non-logging cases), and a hand-built `{ get: mock(...) } as unknown as HttpClient`, following the fake-clock pattern from `packages/core/tests/energy-aggregator.test.ts`. Prove: two calls with one key inside the TTL make one `http.get` call; a call after 5 minutes refetches and returns the new data; two distinct keys for the same URL make two calls; a non-`ok` response rejects with the provider label and `HTTP <status>` and a later call refetches (no cached error); and a mock logger receives no request URL, `appid` value, or cache key on hit, miss, or failure. Restore real timers in `afterEach`. Verify with `bun test packages/core/tests/cached-json-client.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/tests/cached-json-client.test.ts

## 2. Weather services, docs, release, and verification

- [ ] 2.1 Refactor `OpenMeteoService` onto `CachedJsonClient`: construct it inside the existing `(config, http, logger)` constructor with label `Open-Meteo`; delete the private `cache`, `cacheTtlMs`, `fetchedAt`, and `fetchData` members. In `getCurrent()` and `getForecast(days = 5)` build the existing `/v1/forecast` URL with `forecast_days` of `1` and `Math.min(days, 16)` respectively, and call `this.client.get<OMCurrentResponse>(key, url, { latitude, longitude })` with `key` set to the resolved latitude, longitude, and forecast days joined by commas. Keep all response validation, WMO mapping, units, defaults, and public method signatures unchanged; remove the now-duplicated `Fetching Open-Meteo data` debug line. Verify with `bun test packages/core/tests/weather-services.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/src/services/open-meteo-service.ts

- [ ] 2.2 Refactor `OpenWeatherMapService` onto `CachedJsonClient`: construct it inside the existing `(config, http, logger)` constructor with label `OpenWeatherMap`; delete the private `cache`, `cacheTtlMs`, `fetchedAt`, and `fetchOneCall` members. In `getCurrent()` and `getForecast(days = 5)` build the existing `/data/3.0/onecall?lat=…&lon=…&units=metric&appid=…` URL and call `this.client.get<OWMOneCallResponse>(key, url, { latitude, longitude })` with `key` set to the resolved latitude and longitude joined by a comma. Keep all response validation, OWM mapping, defaults, and public method signatures unchanged; remove the now-duplicated `Fetching OpenWeatherMap data` debug line and never pass the URL to the logger. Verify with `bun test packages/core/tests/weather-services.test.ts --conditions=development`.
  - repo: ts-ha
  - deps: 1.1
  - touches: packages/core/src/services/openweathermap-service.ts

- [ ] 2.3 Update the caching note in `docs/services/weather.md` to say both services use the shared 5-minute `CachedJsonClient`, with Open-Meteo keyed by coordinates and `forecastDays` and OpenWeatherMap keyed by coordinates, and add `cached-json-client.ts` to the `packages/core/src/http/` row in `docs/architecture.md`. Keep the note URL-free and do not document an API key.
  - repo: ts-ha
  - deps: 2.1, 2.2
  - touches: docs/services/weather.md, docs/architecture.md

- [ ] 2.4 Add a patch Changeset for `@ts-ha/core` describing the internal cached-JSON-client extraction and confirming no public API, config, cache semantics, or dependency change; list only `@ts-ha/core`.
  - repo: ts-ha
  - deps: 2.1, 2.2
  - touches: .changeset/*.md

- [ ] 2.5 Run the targeted suites (`weather-services`, `cached-json-client`) and then `bun run typecheck && bun run check:ci && bun run test`. Confirm neither weather service declares `cache`, `cacheTtlMs`, `fetchedAt`, `fetchData`, or `fetchOneCall`, that `CachedJsonClient` is absent from `packages/core/src/index.ts` and `scripts/contract-inventory.json`, and that no log call in the client passes the request URL. Fix findings only inside the touched files.
  - repo: ts-ha
  - deps: 1.2, 2.1, 2.2, 2.3, 2.4
  - touches: packages/core/src/http/cached-json-client.ts, packages/core/src/services/**, packages/core/tests/cached-json-client.test.ts, docs/services/weather.md, docs/architecture.md, .changeset/*.md
