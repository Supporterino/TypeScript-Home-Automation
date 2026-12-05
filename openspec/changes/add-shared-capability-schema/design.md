## Context

`Capability` is declared once, in `packages/shared/src/capabilities.ts`, and
`scripts/guard-contracts.ts` pins that single site through
`scripts/contract-inventory.json`. `HomekitAccessoryCatalog`
(`packages/core/src/services/homekit-accessory-catalog.ts`) is the only consumer
that validates the contract by hand: `isCatalogEntry` checks the entry fields, then
`isPersistedCapability` walks a capability and its nested `features`, while
`CAPABILITY_VALUE_TYPES`, `isCapabilityValueType`, and `isOnOffValue` restate the
value and on/off vocabularies. `restore()` counts a failed entry and logs
`Skipping malformed HomeKit accessory catalog entries — starting without them`;
file-level structural errors throw so `JsonFileStore` retries the `.bak` copy.

`packages/shared/src/wall-schema.ts` is the local precedent for a runtime schema
beside a shared type: it imports the type with `import type`, annotates the schema
as `z.ZodType<T>`, and is exposed through its own `./wall-schema` subpath rather
than the root barrel. `@ts-ha/shared` already depends only on `zod`.

## Goals / Non-Goals

**Goals**

- One runtime schema for `Capability`, including the recursive `features` array,
  beside the type in `@ts-ha/shared`.
- One package subpath and one contract-inventory entry, matching `wall-schema`.
- The catalog restores entries exactly as it does today; unknown capability keys
  and nested features survive.

**Non-Goals**

- Changing `Capability`, validating capabilities on every device event, changing
  the catalog file version, or replacing the device-registry persistence guards.
- Adding a second type declaration, a second auth or validation path, a dependency,
  or a `node:` import to `@ts-ha/shared`.
- Documenting the new subpath where the existing `wall-schema` subpath is not
  documented.

## Decisions

### D1 — `capabilities-schema.ts` beside `capabilities.ts`, off the root barrel

The new module is `packages/shared/src/capabilities-schema.ts`, exported as
`@ts-ha/shared/capabilities-schema`. It mirrors `wall-schema.ts`: the schema is
kept off `packages/shared/src/index.ts`, so importing the browser-safe root barrel
does not pull in a validator (or `zod`) for consumers that do not need one. The
export map entry copies the `./wall-schema` shape exactly (development
`types`/`import` to `src`, default to `dist`).

Rejected: exporting from the root barrel (adds the schema to every `@ts-ha/shared`
import and changes the barrel contract), and a differently named file/subpath (the
request fixes `capabilities-schema`).

### D2 — One loose, recursive `z.ZodType<Capability>` schema

```ts
export const capabilitySchema: z.ZodType<Capability> = z.looseObject({
  kind: z.string(),
  // optional fields omitted here
  access: z.looseObject({ readable: z.boolean(), writable: z.boolean() }),
  valueType: z.enum(CAPABILITY_VALUE_TYPES),
  range: z.looseObject({ min: z.number().optional(), max: z.number().optional() }).optional(),
  features: z.array(z.lazy(() => capabilitySchema)).optional(),
  valueOn: z.union([z.string(), z.number(), z.boolean()]).optional(),
  valueOff: z.union([z.string(), z.number(), z.boolean()]).optional(),
  raw: z.unknown().optional(),
});
```

The object is built with `z.looseObject`, not `z.object`: zod 4's `z.object` strips
unknown keys, while the current hand-rolled validator ignores them. `access` and
`range` are loose for the same reason. The schema is annotated
`z.ZodType<Capability>` and imports `Capability` with `import type`, so `Capability`
stays the only type declaration. `features` recurses through `z.lazy`, the standard
pattern for a self-referential schema.

The seven value types are a module-local
`const CAPABILITY_VALUE_TYPES = [...] as const satisfies readonly CapabilityValueType[]`.
The `satisfies` makes a removed union member a compile error without exporting a
second list. The shared test keys its cases by `Record<CapabilityValueType, Capability>`,
so adding a union member without covering it in the schema is a test failure.

Rejected: `z.object(...).passthrough()` (the deprecated zod 4 spelling of the same
behaviour), a schema-derived second type (violates the single-declaration guard and
the request), and stricter required fields (the catalog must keep restoring entries
that only carry the fields `Capability` requires).

### D3 — The catalog delegates only capability validation

`isCatalogEntry` keeps its own checks (`qualifiedId`, `source`, `id`,
`displayName`, the UUID pattern, `lastSeenAt`, and `capabilities` being an array),
then replaces `value.capabilities.every((capability) => isPersistedCapability(capability))`
with `value.capabilities.every((capability) => capabilitySchema.safeParse(capability).success)`.
The candidate object is stored as read, not the parse output, so extra keys survive
even though the annotated schema type hides them. `restore()`'s counting, warning
text, collision handling, and file-level throws are untouched, and
`capabilityFingerprint()` is not edited.

`isPersistedCapability`, `isOnOffValue`, `isCapabilityValueType`,
`CAPABILITY_VALUE_TYPES`, and the now-unused `CapabilityValueType` import are
deleted. The `Capability` type import stays for the `CatalogEntry` field and
`capabilityFingerprint()`.

Rejected: parsing the whole catalog entry with a new schema (a broader change than
requested); rebuilding the stored entry from parse output (needless copy, and it
would risk changing the fingerprint).

### D4 — One contract-inventory entry

`scripts/contract-inventory.json` gains:

```json
{
  "name": "capabilitySchema",
  "kind": "const",
  "definedIn": "packages/shared/src/capabilities-schema.ts",
  "consumers": ["core"]
}
```

`guard-contracts` detects `export const capabilitySchema` in that file and rejects
any re-declaration under a consumer source root; core imports the symbol, so it is
not a declaration site.

### D5 — Tests at both ends of the contract

`packages/shared/tests/capabilities-schema.test.ts` imports the schema from
`../src/capabilities-schema.js` (as `wall.test.ts` does) and covers a minimal
capability, unknown extra keys, nested features, every `valueType` via a
`Record<CapabilityValueType, Capability>` case table, a malformed nested feature,
bad `access`, bad `valueOn`/`valueOff`, and accepted string/number/boolean on/off
values.

`packages/core/tests/homekit-accessory-catalog.test.ts` keeps its existing
dropped-entry, bad-UUID, and `.bak` cases (the `{ kind: "switch" }` capability
there still fails because `access` and `valueType` are required) and adds one
restore case for nested features plus an unknown capability key, asserting deep
equality and a stable fingerprint.

### D6 — Export map, browser safety, release

`packages/shared/package.json` gains the subpath; that is a manifest edit but not a
dependency change, so `bun.lock` is expected to stay byte-identical. The schema
module imports only `zod` and the type-only `./capabilities.js`, so the existing
`import-safety` suite (no `node:` imports, only `zod` beyond relative modules)
keeps passing.

A Changeset records a minor `@ts-ha/shared` (new public subpath) and a patch
`@ts-ha/core` (internal validator replacement). The changeset is included per repo
convention even though core's behaviour is unchanged.

## Contract Changes

- `Capability` and its companions are unchanged and remain single-source in
  `packages/shared/src/capabilities.ts`.
- New shared subpath `@ts-ha/shared/capabilities-schema` exporting
  `capabilitySchema`.
- New `capabilitySchema` entry in `scripts/contract-inventory.json`, consumer
  `core`.
- No dependency-direction edge, no new dependency, and no data-format change.

## Risks / Trade-offs

- **Schema/type drift** → The local tuple is `satisfies readonly CapabilityValueType[]`
  and the test's `Record<CapabilityValueType, Capability>` is exhaustive, so a
  removed or added value type fails compile or test rather than silently narrowing
  restore.
- **Unknown keys** → `z.looseObject` preserves them at runtime; the catalog stores
  the original candidate rather than the parse output, and the core test asserts a
  nested unknown key round-trips. If a future refactor stores parse output, the
  loose object still keeps the key at runtime.
- **Drop count changes** → Required fields stay required, so the existing
  `{ kind: "switch" }` fixture is still dropped. A looser schema would silently
  resurrect a malformed entry and change `dropped`.
- **Structural recovery** → File-level checks in `restore()` are not touched;
  `entries: {}` still throws and the `.bak` test stays green.
- **`z.ZodType<Capability>` with a loose object** → The loose output has an index
  signature; annotating the exported schema is the same pattern `wall-schema.ts`
  uses. `bun run typecheck` is the gate; the fallback is to adjust the schema's
  internal generic, never to cast the exported schema.
- **Docs** → `packages/shared/README.md` and `docs/api-reference.md` do not list the
  existing `wall-schema` subpath, so no docs update is made; a reviewer who wants a
  full subpath table can add it separately.
- **Changeset** → Included per release convention; dropping task 4.1 affects only
  the release note, not code or tests.

## Migration Plan

No data, API, or configuration migration. Catalog files written by the current
validator still load, the file version stays `1`, and the capability fingerprint is
unchanged. Rollback is a code revert.

## Open Questions

None. The request fixes the module path, exported name, schema coverage, catalog
behaviour, contract entry, tests, and verification commands.
