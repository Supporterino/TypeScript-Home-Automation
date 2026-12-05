/**
 * Every changeset must name a workspace package with a valid bump, so a typo in the
 * frontmatter cannot silently drop a release.
 */
import { describe, expect, it } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..", "..");
const CHANGESET_DIR = join(ROOT, ".changeset");
const PACKAGES_DIR = join(ROOT, "packages");
const BUMP_LINE = /^"([^"]+)": (patch|minor|major)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function workspacePackageNames(): Promise<Set<string>> {
  const names = new Set<string>();
  for (const entry of await readdir(PACKAGES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest: unknown = JSON.parse(
      await readFile(join(PACKAGES_DIR, entry.name, "package.json"), "utf8"),
    );
    if (isRecord(manifest) && typeof manifest.name === "string") names.add(manifest.name);
  }
  return names;
}

/** The quoted-package bump lines between the two `---` fences, or `[]` when absent. */
function bumpLines(content: string): string[] {
  const lines = content.split("\n");
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (lines[0]?.trim() !== "---" || end === -1) return [];
  return lines.slice(1, end).filter((line) => line.trim() !== "");
}

describe("changeset frontmatter", () => {
  it("releases only workspace packages with a valid bump", async () => {
    const packages = await workspacePackageNames();
    const files = (await readdir(CHANGESET_DIR)).filter((file) => file.endsWith(".md"));

    for (const file of files) {
      const bumps = bumpLines(await readFile(join(CHANGESET_DIR, file), "utf8"));
      expect(bumps.length).toBeGreaterThan(0);
      for (const line of bumps) {
        const match = BUMP_LINE.exec(line);
        expect(match).not.toBeNull();
        expect(packages.has(match?.[1] ?? "")).toBe(true);
      }
    }
  });
});
