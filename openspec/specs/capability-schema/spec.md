# capability-schema Specification

## Purpose

TBD - created by archiving change add-shared-capability-schema. Update Purpose after archive.

## Requirements

### Requirement: Shared Capability Schema

`@ts-ha/shared` MUST provide `capabilitySchema` in
`packages/shared/src/capabilities-schema.ts` as the runtime companion to the shared
`Capability` contract. The schema MUST import `Capability` with `import type` and
MUST NOT declare a second `Capability` type or interface.

#### Scenario: The schema is a runtime companion

- **WHEN** `capabilities-schema.ts` is inspected
- **THEN** it imports `Capability` with `import type` and declares no `Capability`
  type or interface

### Requirement: Required Capability Fields

`capabilitySchema` MUST require `kind` as a string, `access` with boolean `readable`
and `writable`, and a `valueType` of `boolean`, `numeric`, `enum`, `text`,
`composite`, `list`, or `unknown`.

#### Scenario: A minimal capability validates

- **WHEN** `capabilitySchema.safeParse` is called with
  `{ kind: "switch", access: { readable: true, writable: true }, valueType: "boolean" }`
- **THEN** it returns success, and the parsed value equals the input

#### Scenario: A malformed access is rejected

- **WHEN** `access` is missing, is missing `writable`, or has a non-boolean
  `readable`
- **THEN** `safeParse` returns failure for each case

#### Scenario: Every value type validates

- **WHEN** a minimal capability is parsed once for each of `boolean`, `numeric`,
  `enum`, `text`, `composite`, `list`, and `unknown`
- **THEN** every one returns success

#### Scenario: An unknown value type is rejected

- **WHEN** a capability declares `valueType: "number"` or omits `valueType`
- **THEN** `safeParse` returns failure for each case

### Requirement: Optional Fields and On/Off Encodings

`capabilitySchema` MUST accept optional `name` and `property` strings, `range` with
optional numeric `min`/`max`, numeric `step`, `permittedValues` of strings and/or
numbers, `unit`, `raw` of any value, recursive `features` as an array of
`Capability`, and `valueOn`/`valueOff` as a string, number, or boolean.

#### Scenario: Optional fields validate their declared types

- **WHEN** a capability carries `name`, `property`, `range`
  `{ min: 0, max: 100 }`, `step`, `permittedValues`, `unit`, and `raw`
- **THEN** it parses successfully

#### Scenario: Nested features validate recursively

- **WHEN** a `composite` capability carries `features` with a `numeric` feature and
  a nested `boolean` feature that has an unknown extra key
- **THEN** it succeeds, the parsed `features` array has both entries, and the
  nested unknown key survives

#### Scenario: A malformed nested feature is rejected

- **WHEN** a `composite` capability's `features` array contains
  `{ kind: "numeric" }`
- **THEN** `safeParse` returns failure

#### Scenario: On/off values accept the declared primitive types

- **WHEN** a capability declares `valueOn: "ON"` and `valueOff: 0`, or
  `valueOn: true` and `valueOff: false`
- **THEN** both capabilities parse successfully

#### Scenario: A malformed on/off value is rejected

- **WHEN** `valueOn` is an object, `valueOff` is an array, or either is `null`
- **THEN** `safeParse` returns failure for each case

### Requirement: Loose Capability Objects

The capability, `access`, and `range` objects MUST be loose: unknown extra keys
MUST be accepted and MUST survive a successful `parse`/`safeParse`.

#### Scenario: Unknown extra keys survive validation

- **WHEN** a capability with `vendorExtension: { scale: 2 }`, `extraFlag: true`,
  an extra key inside `access`, and an extra key inside `range` is parsed
- **THEN** it succeeds, and the parsed value still carries every extra key with its
  value

### Requirement: Capability Schema Subpath

`packages/shared/package.json` MUST expose `./capabilities-schema` with the same
shape as `./wall-schema`: `development` resolves `types` and `import` to
`./src/capabilities-schema.ts`, and the default resolves to
`./dist/capabilities-schema.d.ts` and `./dist/capabilities-schema.js`.

#### Scenario: The subpath resolves under development and for publish

- **WHEN** a consumer imports `{ capabilitySchema }` from
  `@ts-ha/shared/capabilities-schema` with the `development` condition, or from the
  built package without it
- **THEN** the import resolves to the schema module and `capabilitySchema.safeParse`
  is a function

### Requirement: Schema Stays Off the Root Barrel

`capabilitySchema` MUST NOT be re-exported from the root `@ts-ha/shared` barrel
(`packages/shared/src/index.ts`).

#### Scenario: The root barrel is unchanged

- **WHEN** `packages/shared/src/index.ts` is inspected
- **THEN** it contains no re-export of `capabilities-schema.js` or
  `capabilitySchema`

### Requirement: Capability Schema Browser Safety

The schema module MUST import only `zod` at runtime and `./capabilities.js`
type-only. It MUST NOT import a `node:` builtin or add a dependency.

#### Scenario: The shared package stays browser-safe

- **WHEN** the shared import-safety suite scans every file under
  `packages/shared/src`
- **THEN** it finds no `node:` import and no non-relative runtime import other than
  `zod`

### Requirement: Capability Restore Validation

`packages/core/src/services/homekit-accessory-catalog.ts` MUST validate every
persisted capability with `capabilitySchema.safeParse`. It MUST NOT declare
`isPersistedCapability`, `isOnOffValue`, `isCapabilityValueType`, or a
`CAPABILITY_VALUE_TYPES` list.

#### Scenario: Core imports rather than declares the schema

- **WHEN** `packages/core/src/services/homekit-accessory-catalog.ts` is inspected
- **THEN** it imports `capabilitySchema` from `@ts-ha/shared/capabilities-schema`
  and contains no `const capabilitySchema` declaration

#### Scenario: The hand-rolled validator is gone

- **WHEN** `homekit-accessory-catalog.ts` is inspected
- **THEN** it contains no `isPersistedCapability`, `isOnOffValue`,
  `isCapabilityValueType`, or `CAPABILITY_VALUE_TYPES`

### Requirement: Catalog Restore Behavior

`restore()` MUST skip and count a malformed persisted entry with the existing
`Skipping malformed HomeKit accessory catalog entries — starting without them`
warning. A structurally invalid file MUST still throw so `JsonFileStore` retries the
`.bak` copy.

#### Scenario: A malformed capability is skipped and the rest load

- **WHEN** a catalog file contains one valid entry and one entry whose capability
  is `{ kind: "switch" }`
- **THEN** `load()` keeps only the valid entry and logs the existing
  skipped-entries warning with `dropped: 1`

#### Scenario: A structurally invalid file still recovers from the backup

- **WHEN** the primary catalog's `entries` field is not an array and a valid `.bak`
  exists
- **THEN** `load()` resolves and the backup entry is restored

### Requirement: Catalog Round-Trip and Fingerprint

A restored capability MUST keep its nested `features` and unknown extra keys
unchanged. `capabilityFingerprint()` MUST remain `JSON.stringify(capabilities)`.

#### Scenario: Nested features and unknown keys round-trip

- **WHEN** a catalog file contains a capability with nested `features` and an
  unknown extra key
- **THEN** after `load()` the stored capability deep-equals the persisted one,
  including the unknown key, and its fingerprint equals the persisted fingerprint
