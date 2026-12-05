## 1. Shared schema

- [x] 1.1 Add `packages/shared/src/capabilities-schema.ts` exporting `capabilitySchema: z.ZodType<Capability>` built with `z.looseObject`: required `kind: z.string()`, `access: z.looseObject({ readable: z.boolean(), writable: z.boolean() })`, and `valueType: z.enum(CAPABILITY_VALUE_TYPES)`; optional `name`/`property`/`unit` strings, `range: z.looseObject({ min: z.number().optional(), max: z.number().optional() }).optional()`, numeric `step`, `permittedValues` of `z.union([z.string(), z.number()])`, recursive `features: z.array(z.lazy(() => capabilitySchema)).optional()`, `valueOn`/`valueOff` as `z.union([z.string(), z.number(), z.boolean()]).optional()`, and `raw: z.unknown().optional()`. Declare the seven value types once as a module-local `const CAPABILITY_VALUE_TYPES = [...] as const satisfies readonly CapabilityValueType[]`, import `Capability` and `CapabilityValueType` with `import type` from `./capabilities.js`, and keep the module off `packages/shared/src/index.ts`. Add the `./capabilities-schema` subpath to `packages/shared/package.json` with the same `development`/`types`/`import` shape as `./wall-schema`. Add `packages/shared/tests/capabilities-schema.test.ts` using `bun:test` and `../src/capabilities-schema.js`, covering a minimal capability, unknown extra keys (including one inside `access`) surviving `parse`, nested features (including a nested unknown key), every `valueType` through a `Record<CapabilityValueType, Capability>` case table, a malformed nested feature, a missing/invalid `access`, a `valueOn` object and `valueOff` array and `null`, and accepted string/number/boolean on/off values. Verify with `bun test packages/shared/tests/capabilities-schema.test.ts --conditions=development`, `bun run typecheck`, and `bun run check:ci`.
  - repo: ts-ha
  - deps: none
  - touches: packages/shared/src/capabilities-schema.ts, packages/shared/package.json, bun.lock, packages/shared/tests/capabilities-schema.test.ts

## 2. Contract inventory

- [x] 2.1 Add one entry to `scripts/contract-inventory.json` after the existing `composeBooleanCapabilityValue` capability entry: `{ "name": "capabilitySchema", "kind": "const", "definedIn": "packages/shared/src/capabilities-schema.ts", "consumers": ["core"] }`. Do not add a second entry, a root-barrel export, or a consumer declaration. Verify with `bun run check:ci` and confirm `guard-contracts` reports one definition site.
  - repo: ts-ha
  - deps: 1.1
  - touches: scripts/contract-inventory.json

## 3. Core catalog restore

- [x] 3.1 In `packages/core/src/services/homekit-accessory-catalog.ts`, import `{ capabilitySchema } from "@ts-ha/shared/capabilities-schema"` and replace the per-capability call in `isCatalogEntry` with `value.capabilities.every((capability) => capabilitySchema.safeParse(capability).success)`. Delete `isPersistedCapability`, `isOnOffValue`, `isCapabilityValueType`, the `CAPABILITY_VALUE_TYPES` list, and the now-unused `CapabilityValueType` import, keeping the `Capability` type import for `capabilityFingerprint()`. Leave `isCatalogEntry`'s other checks, `restore()`'s dropped count, warning text, collision handling, file-level throws, and `capabilityFingerprint()` unchanged; store the candidate object as read rather than the parse output. Add one case to `packages/core/tests/homekit-accessory-catalog.test.ts`: a hand-written entry whose capability is a `composite` with nested `features` (one nested feature carries an unknown key) and an unknown top-level capability key, loaded and asserted deep-equal to the persisted capability with a matching `capabilityFingerprint()`; keep the existing malformed-capability and `.bak` cases unchanged. Verify with `bun test packages/core/tests/homekit-accessory-catalog.test.ts --conditions=development`, `bun run typecheck`, and `bun run check:ci`.
  - repo: ts-ha
  - deps: 1.1, 2.1
  - touches: packages/core/src/services/homekit-accessory-catalog.ts, packages/core/tests/homekit-accessory-catalog.test.ts

## 4. Release and verification

- [x] 4.1 Add a Changeset for a minor `@ts-ha/shared` (new `./capabilities-schema` subpath exporting `capabilitySchema`) and a patch `@ts-ha/core` (catalog restore validation now uses the shared schema, with no behaviour change). State that `Capability`, the catalog file version, the drop-and-warn path, and the fingerprint are unchanged.
  - repo: ts-ha
  - deps: none
  - touches: .changeset/*.md

- [x] 4.2 Run `bun test packages/shared/tests/capabilities-schema.test.ts packages/core/tests/homekit-accessory-catalog.test.ts --conditions=development`, then `bun run typecheck && bun run check:ci && bun run test && bun run build`. Confirm `packages/core/src/services/homekit-accessory-catalog.ts` contains none of `isPersistedCapability`, `isOnOffValue`, `isCapabilityValueType`, or `CAPABILITY_VALUE_TYPES`; confirm `scripts/contract-inventory.json` lists `capabilitySchema` once with `definedIn` `packages/shared/src/capabilities-schema.ts` and consumer `core`; confirm `packages/shared/src/index.ts` does not export the schema. Fix findings only inside the touched files.
  - repo: ts-ha
  - deps: 1.1, 2.1, 3.1, 4.1
  - touches: packages/shared/src/capabilities-schema.ts, packages/shared/package.json, bun.lock, packages/shared/tests/capabilities-schema.test.ts, scripts/contract-inventory.json, packages/core/src/services/homekit-accessory-catalog.ts, packages/core/tests/homekit-accessory-catalog.test.ts, .changeset/*.md
