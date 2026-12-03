---
"@ts-ha/core": patch
---

Unify the engine's ordered teardown so startup rollback and graceful stop run one
labelled sequence declared once, instead of two copies. A failing rollback step now
logs "Shutdown step failed" with its step label rather than being swallowed; the
remaining steps still run and the original startup error is still re-thrown.
Graceful persistence is unchanged — the registry save and the state and device-state
flushes still run from `stop()` and are still skipped on rollback. There is no public
API, configuration, persistence-format, or dependency change, and ordering on the
happy path is identical.
