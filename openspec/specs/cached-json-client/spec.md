# cached-json-client Specification

## Purpose

TBD - created by archiving change extract-cached-json-client. Update Purpose after archive.

## Requirements

### Requirement: Shared Cached JSON Client

`@ts-ha/core` MUST provide one internal `CachedJsonClient` in
`packages/core/src/http/cached-json-client.ts` that wraps the shared `HttpClient` and
owns an in-memory TTL cache of parsed JSON responses. `OpenMeteoService` and
`OpenWeatherMapService` MUST both use it for their API requests. A future provider MUST
be able to reuse it by constructing it with the shared `HttpClient`, a pino `Logger`,
and a provider label.

#### Scenario: Both weather services delegate caching to the client

- **WHEN** `open-meteo-service.ts` and `openweathermap-service.ts` are inspected
- **THEN** each constructs a `CachedJsonClient`, and neither declares its own `cache`,
  `cacheTtlMs`, `fetchedAt`, `fetchData`, or `fetchOneCall`

#### Scenario: A provider reuses the client through the same call shape

- **WHEN** a provider constructs `new CachedJsonClient(http, logger, "Provider")` and
  calls `get<T>(key, url)`
- **THEN** it receives parsed JSON with the same TTL, key-isolation, error, and logging
  behaviour as the weather services, without a new abstraction

### Requirement: String-Keyed TTL Cache

The client MUST store each response with an `ok` status — independent of whether the
provider later accepts the body's shape — under the caller-supplied string key and MUST
serve a cached entry only while less than the configured TTL has elapsed since the entry
was stored. The default TTL MUST be 5 minutes. A cache hit MUST NOT issue an
HTTP request. A stale entry MUST trigger a refetch and MUST be replaced on success. A
non-`ok` response MUST NOT be cached.

#### Scenario: A fresh entry is served without a request

- **WHEN** `get` is called twice with the same key inside the TTL
- **THEN** the second call returns the first response data and the underlying
  `HttpClient.get` is called exactly once

#### Scenario: An expired entry is refetched

- **WHEN** the TTL elapses and `get` is called again with the same key
- **THEN** the client issues a new HTTP request and returns the new response data

#### Scenario: Distinct keys are isolated

- **WHEN** `get` is called with two different keys, even for the same URL
- **THEN** each key issues its own request and each key keeps its own response

#### Scenario: A non-OK response is not cached

- **WHEN** a request for a key returns a non-`ok` response
- **THEN** the call throws and a later call for the same key issues a new request
  instead of serving a stored error

### Requirement: Non-OK Responses Throw a Labelled Error

The client MUST check `response.ok`. On a non-`ok` response it MUST throw an `Error`
whose message names the configured provider label and includes the HTTP status, for
example `Open-Meteo API error: HTTP 500`, and MUST log the failure at error level with
the provider label and status.

#### Scenario: A non-OK response throws a provider-labelled error

- **WHEN** the underlying `HttpClient` resolves `{ ok: false, status: 500 }`
- **THEN** `get` rejects with an error containing the provider label and
  `HTTP 500`

#### Scenario: The error names the provider for an authorization failure

- **WHEN** the underlying `HttpClient` resolves `{ ok: false, status: 401 }` for an
  OpenWeatherMap client
- **THEN** `get` rejects with an error containing `OpenWeatherMap` and `HTTP 401`

### Requirement: URL-Free Logging

The client MUST log a cache hit, a cache miss, and a non-`ok` failure at debug or error
level as appropriate. It MUST NOT log the request URL or any credential. The only
permitted log fields are the provider label, the HTTP status, and the optional
caller-supplied coordinates (`latitude`, `longitude`); no other caller field may be
accepted or logged.

#### Scenario: A request URL carrying an API key never appears in a log record

- **WHEN** `get` is called with a URL containing `appid=<secret>`
- **THEN** no log record produced by the client contains the URL, the `appid` value, or
  the cache key

#### Scenario: Debug logs carry the provider label and coordinates only

- **WHEN** the client logs a cache hit or miss with caller-supplied coordinates
- **THEN** the record contains the provider label and those coordinates, and no URL

### Requirement: Internal-Only Client

`CachedJsonClient` MUST stay internal to `@ts-ha/core`. It MUST NOT be exported from
the package barrel, MUST NOT become a `@ts-ha/shared` contract, and MUST NOT add a
dependency-direction edge or a new dependency.

#### Scenario: The client is absent from the public surface

- **WHEN** `packages/core/src/index.ts` and `scripts/contract-inventory.json` are
  inspected
- **THEN** `CachedJsonClient` is absent from both
