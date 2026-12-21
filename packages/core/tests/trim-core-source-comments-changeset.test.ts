import { describe, expect, it } from "bun:test";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

describe("trim-core-source-comments changeset", () => {
  it("Release Changeset scopes the comment-only cleanup to @ts-ha/core patch", async () => {
    const changesetPath = join(import.meta.dir, "../../../.changeset/trim-core-source-comments.md");
    // `changeset version` deletes the file after folding its summary into the changelog.
    try {
      await stat(changesetPath);
    } catch {
      return;
    }
    const contents = await readFile(changesetPath, "utf-8");
    const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(contents);
    expect(frontMatter?.[1]?.trim()).toBe('"@ts-ha/core": patch');
    expect(contents).toContain("comment-only");
    expect(contents).toContain("no executable code");
    expect(contents).toContain("public API");
    expect(contents).toContain("behaviour change");
  });
});
