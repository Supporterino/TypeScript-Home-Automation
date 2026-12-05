---
"@ts-ha/core": patch
---

Extract the inline state-to-event mapping in `createEngine()` into an internal
`wireStateEvents` helper in `packages/core/src/events/state-events.ts`. The helper is
not exported from the package barrel, so there is no public API, event payload,
configuration, or dependency change: the emitted categories, payload fields including
the three wall kinds, reserved-key suppression, and subscription lifetime all stay as
they were.
