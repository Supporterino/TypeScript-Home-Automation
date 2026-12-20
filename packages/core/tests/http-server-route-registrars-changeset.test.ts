import { describe, expect, it } from "bun:test";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

describe("split-http-server-route-registrars changeset", () => {
  it("scopes the route-registrar split changeset to @ts-ha/core patch", async () => {
    const changesetPath = join(
      import.meta.dir,
      "../../../.changeset/honest-herons-split-routes.md",
    );
    // `changeset version` deletes the file after folding its summary into the changelog.
    try {
      await stat(changesetPath);
    } catch {
      return;
    }
    const contents = await readFile(changesetPath, "utf-8");
    const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(contents);
    expect(frontMatter?.[1]?.trim()).toBe('"@ts-ha/core": patch');
    expect(contents).toContain("buildApp()");
    expect(contents).toContain("readJsonBody");
    expect(contents).toContain("readinessResponse");
    expect(contents).toContain("no public API");
  });
});
