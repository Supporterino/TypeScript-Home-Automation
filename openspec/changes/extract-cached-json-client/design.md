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
passing; the change adds new provider-level scenario cases to that same suite and new
documentation assertions to `packages/core/tests/weather-services-docs.test.ts` (D7).

## Goals / Non-Goals

**Goals**

- One internal cache/`ok`/logging implementation for JSON HTTP responses.
- Identical 5-minute TTL, per-location isolation, and error text.
- No request URL or API key in any log record.
- A client-level test suite for hits, expiry, key isolation, non-`ok`, and logging, plus
  the provider-level scenario cases in the weather suite and the documentation
  assertions (D7).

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

  async get<T>(
    key: string,
    url: string,
    logFields?: { latitude?: number; longitude?: number },
  ): Promise<T>;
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
`"HTTP 500"` / `"HTTP 401"` assertions) are unchanged. The check runs before the cache
write, so a non-`ok` response is never stored. The client calls only `http.get`; the
non-`ok` tests mock only that method.

The boundary is `response.ok`, not body validity. An `ok` response is stored before the
provider validates its shape, so a 2xx body that is really an error — for example
OpenWeatherMap's `{ "cod": 401, "message": "invalid api key" }` — is cached, and the
provider's shape check then throws; the next call inside the TTL replays that body and
throws again. This matches the previous single-entry caches, which also stored the
parsed body after the `ok` check and before mapping, so the extraction keeps it and a
shape-validation hook is out of scope. The still-in-force `weather-services`
`Error Handling` requirement's "Not cache error responses" is therefore read as
covering non-`ok` and thrown failures, which this change preserves; the modified
`Caching` requirement states that scope explicitly.

Rejected: returning `HttpResponse` and checking `ok` in each service. That is the
duplication being removed.

### D5 — Logging carries no URL

The client logs a cache hit and a miss at debug with
`{ ...logFields, provider: providerLabel }`, and a failure at error with
`{ provider, status }`. `logFields` is typed as
`{ latitude?: number; longitude?: number }`, so a caller can pass coordinates and
nothing else: a credential field cannot be compiled into the record even by mistake,
and the client adds only the provider label. The approved task 1.1 text still spells the
parameter as `Record<string, unknown>`; this design's type supersedes that spelling
without changing the parameter's name, position, or behaviour, and `tasks.md` stays as
approved. The weather services pass `{ latitude, longitude }`. Neither the URL nor the
cache key is logged. The services' current `"Fetching ... data"` debug lines are removed
because the client now emits the hit/miss record with the same coordinates; this avoids
logging "Fetching" on a cache hit.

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

Documentation assertions go to `packages/core/tests/weather-services-docs.test.ts`, the
suite that reads the docs files. They cover the updated `docs/services/weather.md`
caching note (it names the shared internal `CachedJsonClient`, states the 5-minute TTL,
coordinate-keyed entries and the Open-Meteo horizon key, and states that a provider
error is thrown rather than cached, with no provider URL, path, or API key) and the
`docs/architecture.md` `http/` row plus the `HttpClient` note naming
`CachedJsonClient`.

Test file ownership: neither weather suite is named in any approved task's `touches`
(2.5 lists `packages/core/src/services/**` and `cached-json-client.test.ts`), so a retry
or a `test:affected` rerun would not route these edits to the task that owns them. Task
2.5 owns both suites: its `touches` line must gain
`packages/core/tests/weather-services.test.ts` and
`packages/core/tests/weather-services-docs.test.ts`, with no other metadata change, and
no other task may edit either suite. A reword may not change `tasks.md` metadata (same
ids, metadata, and task count), so this pass records the requirement here, in Risks, and
in Open Questions for the factory or a reviewer to apply by amending `tasks.md` and
re-recording approval.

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
- **Caller-supplied log fields** → `logFields` is typed to optional `latitude` /
  `longitude`, so the compiler rejects an extra field such as a credential and the
  client never logs the URL, the cache key, or any field it was not given. A future
  provider needing more context must extend that type deliberately instead of passing an
  arbitrary record.
- **Bounded FIFO cache** → The map holds at most 100 entries (or the constructor's
  `maxEntries`) and evicts the oldest inserted key when full, regardless of freshness.
  A fresh entry can therefore be evicted before its TTL, and a later call for that key
  refetches instead of hitting the cache, so upstream request counts can rise when a
  provider exceeds the bound. The weather key space is small (configured/override
  locations × horizons), so eviction is not expected today; a future provider with a
  larger key space should size `maxEntries` deliberately or choose a TTL- or
  hit-aware policy.
- **Cached 2xx error bodies** → Because the client keys off `response.ok`, a provider
  that returns an error payload with HTTP 200 has that body cached, so later calls inside
  the TTL throw from the provider's shape check without refetching. This is the previous
  single-entry behaviour, unchanged; a shape-validation hook or a separate short TTL for
  such bodies is a separate change.
- **Weather-suite additions and `touches`** → The new cases land in
  `packages/core/tests/weather-services.test.ts` and
  `packages/core/tests/weather-services-docs.test.ts`, but the approved `tasks.md` names
  neither path in any task's `touches`. D7 records the resolution: task 2.5 owns both
  files, and its `touches` must be widened with those two paths before implementation so
  a retry or a `test:affected` rerun routes the edits correctly. A reword cannot make
  that edit without changing the approved task metadata, so the factory or a reviewer
  must amend `tasks.md` and re-record approval.
- **Fake timers in tests** → Restore real timers in `afterEach` so later suites in the
  same process are unaffected.
- **No retry/timeout change** → `HttpClient` defaults still apply; the client adds no
  policy.

## Migration Plan

No data or API migration. The cache is in-memory and was already scoped to a service
instance; a restart starts empty as before. Rollback is a code revert.

## Open Questions

No open behavioural questions: the request fixes the scope, key schemes, TTL, error
text, and acceptance criteria. Two process items remain, both edits to the approved task
list: task 2.5's `touches` must gain
`packages/core/tests/weather-services.test.ts` and
`packages/core/tests/weather-services-docs.test.ts` with no other metadata change (D7),
and task 1.1's parameter text should carry the narrowed `logFields` type from D1/D5. A
reword must leave `tasks.md` ids, metadata, and task count unchanged, so these need the
factory or a reviewer to amend `tasks.md` and re-record approval outside the reword
pass.
