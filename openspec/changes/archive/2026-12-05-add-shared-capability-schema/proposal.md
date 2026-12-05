## Why

`HomekitAccessoryCatalog` decides which persisted entries survive a restore with a
hand-rolled 70-line structural validator for `Capability`, including its recursive
`features` array. That duplicates the shared capability vocabulary inside one core
service and will drift whenever the vocabulary changes. The type already lives in
`@ts-ha/shared`, but has no runtime companion; a zod schema next to the type gives
every package one validator and leaves the catalog with only its own entry and
file concerns.

## What Changes

- Add `packages/shared/src/capabilities-schema.ts` exporting `capabilitySchema`, a
  loose zod schema for the shared `Capability` contract with the recursive
  `features` array. `Capability` stays the only type declaration; the schema
  imports it with `import type`.
- Add the `./capabilities-schema` subpath to `packages/shared/package.json`,
  mirroring `./wall-schema` (`development` resolves to `src`, the default to
  `dist`). Keep the schema off the root barrel, as `wall-schema` is.
- Replace `isPersistedCapability`, `isOnOffValue`, `isCapabilityValueType`, and
  `CAPABILITY_VALUE_TYPES` in
  `packages/core/src/services/homekit-accessory-catalog.ts` with one
  `capabilitySchema.safeParse` per persisted capability, keeping the structural
  entry guard and the drop-and-warn restore path.
- Add the `capabilitySchema` entry to `scripts/contract-inventory.json`
  (`kind: "const"`, `definedIn` the new file, `consumers: ["core"]`).
- Add `packages/shared/tests/capabilities-schema.test.ts` covering a minimal
  capability, unknown extra keys, nested features, every `valueType`, and rejection
  of a bad `access`/`valueOn`/`valueOff`; extend
  `packages/core/tests/homekit-accessory-catalog.test.ts` with nested-features,
  unknown-key, and malformed-capability restore coverage.
- Add a Changeset: minor `@ts-ha/shared` for the new subpath export, patch
  `@ts-ha/core` for the internal validator replacement.

## Capabilities

### New Capabilities

- `capability-schema`: the runtime validation companion to `Capability`, its
  package subpath, its contract-inventory entry, and the HomeKit catalog restore
  path that consumes it.

### Modified Capabilities

None. The catalog's observable restore behaviour — skip a malformed entry with the
existing warning, recover from `.bak` on a structurally invalid file, and keep
`capabilityFingerprint()` byte-identical — is unchanged, so `homekit`'s
"Accessory Identity Persistence" contract needs no delta.

## Impact

- Repo: `ts-ha`.
- Code: new `packages/shared/src/capabilities-schema.ts`;
  `packages/shared/package.json` gains one export subpath;
  `packages/core/src/services/homekit-accessory-catalog.ts` loses its capability
  validator and helpers.
- Contracts: `Capability` is unchanged and remains single-source; the new
  `capabilitySchema` is pinned in `scripts/contract-inventory.json` with `core` as
  its only consumer. No dependency-direction edge and no new dependency is added;
  `@ts-ha/shared` keeps `zod` as its only runtime dependency.
- Data: no migration. The catalog file version and entry shape do not change; old
  files still load, and unknown capability keys survive a restore.
- Tests: a new shared schema suite, plus catalog regression coverage for nested
  features, unknown keys, and a malformed capability.
- Release: minor `@ts-ha/shared` / patch `@ts-ha/core` Changeset.
- Docs: none. Neither `packages/shared/README.md` nor `docs/api-reference.md` lists
  the existing `wall-schema` subpath, so this change follows that precedent.
