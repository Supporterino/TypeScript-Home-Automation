---
"@ts-ha/core": patch
---

Extract the engine's component construction and wiring from `engine.ts` into an
internal `buildEngineWiring()` module (`packages/core/src/engine-wiring.ts`).
`createEngine()` now delegates construction to it; the module is not exported
from the package barrel. Construction order, child logger bindings, service
resolution, log messages, service registration order, event wirings, and
startup/teardown behaviour are unchanged, so there is no public API, behaviour,
configuration, contract, dependency, or documentation change.
