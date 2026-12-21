---
"@ts-ha/core": patch
---

Clean up comments across `packages/core/src`: drop comments that restate the code,
duplicate JSDoc/inline pairs, history narration, and section banners, and compress the
remaining exported JSDoc. Security, ordering, and identity invariants and their markers
are preserved, and the source-inspecting tests stay green. This is a comment-only
change: there is no executable code, public API, type, configuration, on-disk format,
or behaviour change.
