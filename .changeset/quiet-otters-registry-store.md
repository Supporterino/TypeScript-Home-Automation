---
"@ts-ha/core": patch
---

Move the Zigbee device registry's load and save onto the shared internal
`JsonFileStore` helper. Snapshots, defaults, options, log lines, and the on-disk
format are unchanged, so there is no public API, configuration, or behaviour change.
