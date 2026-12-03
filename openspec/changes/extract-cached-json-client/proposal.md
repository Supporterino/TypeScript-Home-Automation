## Why

`OpenMeteoService` and `OpenWeatherMapService` each carry their own five-minute
response cache, coordinate-keyed lookup, and `response.ok` error path. That cache,
lookup, and error-path code differs only in the key shape and the URL each service
builds, so a third weather provider would start from a third copy. Moving that shared
logic into one internal `CachedJsonClient` removes roughly 100 duplicated lines and
leaves each provider responsible only for its URL construction and response mapping.

## What Changes

- Add an internal `CachedJsonClient` in `packages/core/src/http/cached-json-client.ts`
  that wraps the shared `HttpClient` with a string-keyed in-memory TTL cache
  (default 5 minutes, bounded to 100 entries with oldest-first FIFO eviction), an
  `ok` check that throws a provider-labelled error, and debug/error logging.
- Refactor `OpenMeteoService` and `OpenWeatherMapService` to construct and use the
  client; delete their private `cache`, `cacheTtlMs`, `fetchedAt`, `fetchData`, and
  `fetchOneCall` members. Each service keeps its URL construction and response
  mapping.
- Preserve cache semantics: Open-Meteo keys on latitude, longitude, and
  `forecastDays`; OpenWeatherMap keys on latitude and longitude. A cache entry never
  serves another location or a shorter forecast than requested.
- Never log the request URL: the OpenWeatherMap URL carries `appid`. The client logs
  only the provider label, caller-supplied coordinates, and HTTP status.
- Keep both constructors, `WeatherService` methods, defaults, and
  `OpenMeteoConfig` / `OpenWeatherMapConfig` unchanged.
- Add `packages/core/tests/cached-json-client.test.ts` covering cache hits, TTL
  expiry, key isolation, a non-`ok` response, and URL-free logging.
- Sync the caching note in `docs/services/weather.md` and the `http/` row in
  `docs/architecture.md`, and add a patch Changeset for `@ts-ha/core`.

## Capabilities

### New Capabilities

- `cached-json-client`: one internal string-keyed TTL cache around `HttpClient` with a
  provider-labelled non-`ok` error path and URL-free logging, shared by the weather
  services.

### Modified Capabilities

- `weather-services`: the Caching requirement now states that both implementations
  delegate to the shared client, that Open-Meteo includes the forecast horizon in its
  key, and that OpenWeatherMap keys on coordinates only.

## Impact

- Repo: `ts-ha`.
- Code: new `packages/core/src/http/cached-json-client.ts`;
  `packages/core/src/services/open-meteo-service.ts`;
  `packages/core/src/services/openweathermap-service.ts`.
- Tests: new `packages/core/tests/cached-json-client.test.ts`; the existing
  `packages/core/tests/weather-services.test.ts` cases stay unchanged and keep passing,
  and new provider-level scenario cases are added to that same suite. New documentation
  assertions cover the updated caching note and the core `http/` architecture row in
  `packages/core/tests/weather-services-docs.test.ts`.
- Docs: `docs/services/weather.md`, `docs/architecture.md`.
- Release: patch Changeset for `@ts-ha/core`.
- APIs/contracts/data: no public API or `@ts-ha/shared` contract change, no
  `scripts/contract-inventory.json` entry, no dependency-direction edge, and no new
  dependency. `CachedJsonClient` stays internal to `@ts-ha/core` and is not exported
  from the package barrel.
