import { describe, expect, it } from "bun:test";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

describe("extract-engine-wiring changeset", () => {
  it("scopes the engine-wiring extraction changeset to @ts-ha/core patch", async () => {
    const changesetPath = join(import.meta.dir, "../../../.changeset/witty-dingos-wire-floor.md");
    // `changeset version` deletes the file after folding its summary into the changelog.
    try {
      await stat(changesetPath);
    } catch {
      return;
    }
    const contents = await readFile(changesetPath, "utf-8");
    const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(contents);
    expect(frontMatter?.[1]?.trim()).toBe('"@ts-ha/core": patch');
    expect(contents).toContain("buildEngineWiring()");
    expect(contents).toContain("packages/core/src/engine-wiring.ts");
    expect(contents).toContain("no public API");
    expect(contents).toContain("dependency");
  });
});
