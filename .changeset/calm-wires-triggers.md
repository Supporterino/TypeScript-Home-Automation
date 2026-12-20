---
"@ts-ha/core": patch
---

Replace `AutomationManager`'s six parallel trigger-teardown maps (`mqttHandlers`,
`stateHandlers`, `webhookPaths`, `deviceStateHandlers`, `deviceJoinedHandlers`,
`deviceLeftHandlers`) with one `cleanups: Map<Automation, (() => void)[]>` list that
records each wired trigger's release as a closure and runs all of them before
`onStop()`. Webhook conflict detection now scans active records' cached triggers and is
a no-op without the HTTP server. This is an internal, behavior-preserving refactor:
there is no public API, behavior, configuration, contract, or dependency change, and
the cron job-id format, warnings, and error messages are unchanged.
