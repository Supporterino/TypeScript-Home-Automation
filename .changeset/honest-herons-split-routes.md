---
"@ts-ha/core": patch
---

Split `HttpServer.buildApp()` route registration into nine private per-domain
registrar methods, and replace the repeated inline JSON request-body parsing and
the `/readyz` + `/api/status` readiness payload with private `readJsonBody` and
`readinessResponse` helpers. Every route path, method, auth rule, status code,
response body, and log line is unchanged: there is no public API, route behavior,
`@ts-ha/shared` contract, dependency, or configuration change.
