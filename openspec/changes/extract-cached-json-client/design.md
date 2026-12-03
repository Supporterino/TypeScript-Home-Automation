## Context

`OpenMeteoService` (`packages/core/src/services/open-meteo-service.ts:57-184`) and
`OpenWeatherMapService` (`packages/core/src/services/openweathermap-service.ts:81-192`)
each hold a private single-entry cache (`cache`, `cacheTtlMs`, `fetchedAt`) and repeat
the same three steps: build the URL, `await this.http.get<T>(url)`, and throw
`"<Provider> API error: HTTP <status>"` when `!response.ok`. They differ only in the
cache key and the URL. `HttpClient`
(`packages/core/src/http/http-client.ts:78-242`) already returns
`HttpResponse<T> { ok, status, headers, data }` and sanitizes `appid`/`apikey` in its
own logs, but the new wrapper must log no URL at all.

The refactor is behaviour-preserving for both providers: constructors
`(config, http, logger)`, the `WeatherService` methods, defaults, and the
`OpenMeteoConfig` / `OpenWeatherMapConfig` types stay byte-compatible. Each existing
case in `packages/core/tests/weather-services.test.ts` (mapping, URL shape, location
override isolation, `HTTP 500` / `HTTP 401` errors) stays unchanged and must keep
passing; the change adds new provider-level scenario cases to that same suite (D7).

## Goals / Non-Goals

**Goals**

- One internal cache/`ok`/logging implementation for JSON HTTP responses.
- Identical 5-minute TTL, per-location isolation, and error text.
- No request URL or API key in any log record.
- A client-level test suite for hits, expiry, key isolation, non-`ok`, and logging, plus
  the provider-level scenario cases in the weather suite.

**Non-Goals**

- New weather providers, condition mapping, units, or weather types.
- Changes to `HttpClient`, engine weather wiring, retries, or timeouts.
- Exporting the client from the package barrel or changing a `@ts-ha/shared` contract.

## Decisions

### D1 — `CachedJsonClient` as a class in `packages/core/src/http/`

```ts
const DEFAULT_MAX_ENTRIES = 100;

export class CachedJsonClient {
  constructor(
    http: HttpClient,
    logger: Logger,
    providerLabel: string,
    ttlMs = 5 * 60 * 1000,
    maxEntries = DEFAULT_MAX_ENTRIES,
  );

  async get<T>(key: string, url: string, logFields?: Record<string, unknown>): Promise<T>;
}
```

A per-instance `Map<string, { data: unknown; fetchedAt: number }>` holds the entries.
`get` checks `Date.now() - entry.fetchedAt < ttlMs`, returns `entry.data as T` on a hit,
otherwise deletes the expired entry, calls `http.get<T>(url)`, and stores
`response.data` on success. The map is instance-scoped, so two providers never share
entries.

The cache is bounded to `maxEntries` (default 100) so a future provider with an
unbounded key space cannot grow it without limit. On a store, while the map is at the
bound it deletes its oldest inserted key (Map preserves insertion order) and then
inserts the new entry. This is plain FIFO, not a TTL- or hit-aware policy: the evicted
entry may still be fresh, so a later call for that key refetches before the TTL elapses
and adds an upstream request. Both weather services rely on the defaults — three
constructor arguments — and their key space (configured/override locations × Open-Meteo
horizons) stays far below 100, so no eviction occurs in practice and the existing
provider assertions are unaffected.

Rejected: a separate generic cache abstraction plus a fetcher (the cache only exists to
wrap this HTTP call); a module-level map (hidden shared state); an unbounded map (a
future provider with unbounded keys would leak memory).

### D2 — The caller owns the key

The client does not derive keys. `OpenMeteoService` passes
`` `${latitude},${longitude},${forecastDays}` `` and `OpenWeatherMapService` passes
`` `${latitude},${longitude}` ``. This keeps the key scheme next to the URL it describes
and preserves both invariants: a location override never hits another location's entry,
and a one-day Open-Meteo response never satisfies a longer forecast.

Rejected: keying on the URL. It would work today but couples correctness to query-string
shape and would silently break if a provider moved coordinates into headers.

### D3 — Strict Open-Meteo key versus the old `>=` reuse

The old single-entry cache reused a response when `cache.forecastDays >= forecastDays`.
With a key that includes `forecastDays`, `getForecast(5)` then `getCurrent()` refetches
instead of reusing the five-day response. The data returned is identical; only the
request count differs, and no existing test asserts that order. The `/api/weather`
handler calls `getCurrent()` then `getForecast(days)` (`http-server.ts:912-941`), which
already issued two requests under the old code because `1 >= days` is false for
`days > 1`.

Rejected: a "covers at least N days" lookup. It would need a second index, break the
single-key contract, and reintroduce the cross-horizon reuse the request forbids.

### D4 — Error path lives in the client

On `!response.ok` the client logs
`{ provider: providerLabel, status: response.status }` at error level and throws
`` new Error(`${providerLabel} API error: HTTP ${response.status}`) ``. Provider labels
are `"Open-Meteo"` and `"OpenWeatherMap"`, so the existing messages (and the
`"HTTP 500"` / `"HTTP 401"` assertions) are unchanged. The failure is thrown before the
cache write, so errors are never cached. The client calls only `http.get`; the
non-`ok` tests mock only that method.

Rejected: returning `HttpResponse` and checking `ok` in each service. That is the
duplication being removed.

### D5 — Logging carries no URL

The client logs a cache hit and a miss at debug with
`{ ...logFields, provider: providerLabel }`, and a failure at error with
`{ provider, status }`. `logFields` is optional and the weather services pass only
`{ latitude, longitude }`. Neither the URL nor the cache key is logged. The services'
current `"Fetching ... data"` debug lines are removed because the client now emits the
hit/miss record with the same coordinates; this avoids logging "Fetching" on a cache
hit.

Rejected: logging the key. Open-Meteo's key includes coordinates and is harmless today,
but the client accepts arbitrary keys and must not assume they are non-sensitive.
Rejected: relying on `HttpClient`'s `sanitizeUrl`. It masks `appid`, but the requirement
is that this wrapper logs no URL at all.

### D6 — Construction and public surface

Each service builds the client in its existing constructor:
`this.client = new CachedJsonClient(http, logger, "Open-Meteo")`. The constructor
signature is unchanged. `fetchData` / `fetchOneCall` are deleted; each public method
builds its own URL and calls `this.client.get<T>(key, url, { latitude, longitude })`.
The client is not added to `packages/core/src/index.ts`, `scripts/contract-inventory.json`,
or any package manifest.

### D7 — Tests

New `packages/core/tests/cached-json-client.test.ts` follows core test conventions
(`bun:test`, silent pino, a hand-built `{ get: mock(...) } as unknown as HttpClient`,
`jest.useFakeTimers()` / `setSystemTime` as in `energy-aggregator.test.ts:85-93`):

1. **Hit** — two `get` calls with one key produce one `http.get`.
2. **TTL expiry** — advance past 5 minutes; the next call refetches and returns new data.
3. **Key isolation** — two keys for the same URL produce two calls.
4. **Non-`ok`** — rejects with the provider label and `HTTP <status>`; a second call
   refetches, proving no error was cached.
5. **Logging** — a mock logger receives no URL and no `appid` value on hit, miss, or
   failure.

The existing `packages/core/tests/weather-services.test.ts` cases stay unchanged and
remain the provider regression proof. That suite is extended rather than frozen: new
cases cover the provider-level scenarios in the modified `weather-services` capability —
repeated calls for the same key reuse the response with a single `http.get`, a location
override bypasses another location's entry, `getCurrent()` followed by `getForecast(5)`
requests `forecast_days=5` instead of reusing the one-day entry, an entry older than five
minutes refetches, a non-`ok` response throws without being cached, and neither service
declares `cache`, `cacheTtlMs`, `fetchedAt`, `fetchData`, or `fetchOneCall` while each
references `CachedJsonClient` (a source check, as the delegation scenario requires). A
provider-level logging case asserts that no record from `OpenWeatherMapService` carries
the request URL, the `appid` value, or the `onecall` path.

## Contract Changes

None. `CachedJsonClient` is `@ts-ha/core`-internal. `@ts-ha/shared`, the contract
inventory, and the dependency graph are untouched; the only edge is the existing
`core` → `shared`.

## Risks / Trade-offs

- **Open-Meteo request order** → `getForecast(n)` before `getCurrent()` now makes two
  requests instead of reusing. Same data; no test asserts that order. Documented in
  `docs/services/weather.md`.
- **Coordinate string keys** → Keys use the resolved numbers' default string form
  (`1` and `1.0` produce the same key). This matches the old exact-number comparison for
  values received from config or JSON; no rounding is introduced.
- **Caller-supplied log fields** → The client spreads `logFields` into its debug record.
  The weather services pass only coordinates; a future caller must not pass credentials.
  The client itself never logs the URL or key.
- **Bounded FIFO cache** → The map holds at most 100 entries (or the constructor's
  `maxEntries`) and evicts the oldest inserted key when full, regardless of freshness.
  A fresh entry can therefore be evicted before its TTL, and a later call for that key
  refetches instead of hitting the cache, so upstream request counts can rise when a
  provider exceeds the bound. The weather key space is small (configured/override
  locations × horizons), so eviction is not expected today; a future provider with a
  larger key space should size `maxEntries` deliberately or choose a TTL- or
  hit-aware policy.
- **Weather-suite additions and `touches`** → The new provider-level cases land in
  `packages/core/tests/weather-services.test.ts`, but the approved `tasks.md` names that
  file in no task's `touches` (2.5 covers `packages/core/src/services/**` and
  `cached-json-client.test.ts` only). The task list is frozen for this reword, so the
  globs must be widened for whichever task adds those cases before implementation, or
  the edits fall outside its allowed files.
- **Fake timers in tests** → Restore real timers in `afterEach` so later suites in the
  same process are unaffected.
- **No retry/timeout change** → `HttpClient` defaults still apply; the client adds no
  policy.

## Migration Plan

No data or API migration. The cache is in-memory and was already scoped to a service
instance; a restart starts empty as before. Rollback is a code revert.

## Open Questions

None on behaviour: the request fixes the scope, key schemes, TTL, error text, and
acceptance criteria. One process question remains — should the approved `tasks.md`
`touches` be widened to include `packages/core/tests/weather-services.test.ts`, and on
which task? This reword keeps the task list exactly as approved and does not change it.
