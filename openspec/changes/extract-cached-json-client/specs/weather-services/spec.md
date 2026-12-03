## MODIFIED Requirements

### Requirement: Caching

Both implementations MUST cache responses in-memory through the shared internal
`CachedJsonClient` with a 5-minute TTL. Cache entries MUST be isolated by location and,
for Open-Meteo, by forecast horizon. A non-`ok` response MUST NOT be cached. An `ok`
response is stored before the provider validates its body, so that guarantee covers only
non-`ok` responses and thrown failures.

#### Scenario: Repeated calls for the same key reuse the response

- **WHEN** a service is called twice for the same location and the same forecast
  horizon within five minutes
- **THEN** the second call returns the cached response and no second HTTP request is
  made

#### Scenario: A location override bypasses another location's cache

- **WHEN** `getCurrent()` is called for the configured location and then with a
  different `location` override
- **THEN** the second call issues its own request and neither location is served the
  other's cached response

#### Scenario: Open-Meteo does not serve a shorter forecast

- **WHEN** `getCurrent()` (one forecast day) is followed by `getForecast(5)` for the
  same location within five minutes
- **THEN** the forecast call requests `forecast_days=5` instead of reusing the one-day
  entry

#### Scenario: A stale entry triggers a refetch

- **WHEN** more than five minutes have elapsed since a response was cached
- **THEN** the next call for the same location and horizon issues a new HTTP request

#### Scenario: A non-OK response throws and is not cached

- **WHEN** the provider returns a non-`ok` response
- **THEN** the call throws an error naming the provider and carrying the HTTP status,
  and the failure is not stored as a cache entry
