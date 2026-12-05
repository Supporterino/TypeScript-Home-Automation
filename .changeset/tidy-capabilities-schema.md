---
"@ts-ha/shared": minor
"@ts-ha/core": patch
---

Add the `@ts-ha/shared/capabilities-schema` subpath exporting `capabilitySchema`, a
loose zod schema for the shared `Capability` contract including its recursive
`features` array. The schema is a runtime companion to the existing type: `Capability`
stays the single declaration in `packages/shared/src/capabilities.ts`, the schema is not
re-exported from the root barrel, and `@ts-ha/shared` keeps `zod` as its only runtime
dependency.

`@ts-ha/core`'s HomeKit accessory catalog now validates persisted capabilities with
`capabilitySchema.safeParse` instead of a hand-rolled validator. There is no behaviour
change: `Capability`, the catalog file version, the drop-and-warn restore path, collision
handling, and `capabilityFingerprint()` are unchanged, and unknown capability keys
including nested feature keys still survive a restore.
