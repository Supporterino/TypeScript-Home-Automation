---
"@ts-ha/core": patch
---

Move the duplicated response-cache steps in the Open-Meteo and OpenWeatherMap
services — cache lookup, URL fetch, `ok` check, provider-labelled `HTTP <status>`
error, and URL-free logging — onto one internal `CachedJsonClient` in
`packages/core/src/http/cached-json-client.ts`. The client is not exported from the
package barrel, so there is no public API, configuration, cache-semantics, or
dependency change: the 5-minute TTL, per-location cache keys, and never caching
errors all stay as they were.
