---
"@ts-ha/cli": patch
---

Extract the CLI's repeated `--json` guard into a single `outputJson(json, value)` helper
in `packages/cli/src/format.ts`. Every read command that supports `--json` now calls it,
so the pretty-printed JSON path exists once. This is a CLI-internal refactor: no command
signature, flag, or exit-code change, and no output-byte change — the helper prints the
identical `JSON.stringify(value, null, 2)` text through `console.log`. There is no
dependency change and no public API change.
