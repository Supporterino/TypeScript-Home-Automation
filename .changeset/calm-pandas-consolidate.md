---
"@ts-ha/core": patch
---

Consolidate the JSON file persistence lifecycle used by state, device state, and the
HomeKit accessory catalog into one internal `JsonFileStore` helper. No public API,
on-disk format, or behaviour change: load-with-backup, the coalescing write-behind
timer, serialized saves, atomic writes, and the `persist` opt-out are unchanged.
