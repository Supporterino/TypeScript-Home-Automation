import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { outputJson } from "../src/format.js";

const originalLog = console.log;

const REPO_ROOT = join(import.meta.dir, "../../..");

interface SourceFile {
  path: string;
  text: string;
}

/** Read every `.ts` file under a directory, recursively. */
async function sourceFiles(dir: string): Promise<SourceFile[]> {
  const entries = await readdir(dir, { recursive: true });
  const files: SourceFile[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(".ts")) continue;
    const path = join(dir, entry);
    files.push({ path, text: await readFile(path, "utf-8") });
  }
  return files;
}

beforeEach(() => {
  console.log = mock(() => {}) as unknown as typeof console.log;
});

afterEach(() => {
  console.log = originalLog;
});

describe("outputJson", () => {
  it("the helper prints pretty JSON and reports that it printed", () => {
    const value = { count: 2, devices: [{ id: "lamp", reachable: true }] };
    const log = console.log as ReturnType<typeof mock>;

    expect(outputJson(true, value)).toBe(true);
    expect(log.mock.calls).toHaveLength(1);

    const [text] = log.mock.calls[0] ?? [];
    expect(text).toBe(JSON.stringify(value, null, 2));
  });

  it("the helper prints nothing when JSON output is off", () => {
    const log = console.log as ReturnType<typeof mock>;

    expect(outputJson(false, { count: 2 })).toBe(false);
    expect(log.mock.calls).toHaveLength(0);
  });

  it("nested output keeps two-space indentation and one trailing newline", () => {
    const log = console.log as ReturnType<typeof mock>;

    outputJson(true, { a: 1, b: [true, null] });

    expect(log.mock.calls).toHaveLength(1);
    const [text] = log.mock.calls[0] ?? [];
    expect(text).toBe('{\n  "a": 1,\n  "b": [\n    true,\n    null\n  ]\n}');
  });

  it("prints only once on a later true call after a false call", () => {
    const log = console.log as ReturnType<typeof mock>;

    expect(outputJson(false, { count: 1 })).toBe(false);
    expect(outputJson(true, { count: 2 })).toBe(true);

    expect(log.mock.calls).toHaveLength(1);
    const [text] = log.mock.calls[0] ?? [];
    expect(text).toBe(JSON.stringify({ count: 2 }, null, 2));
  });
});

describe("outputJson adoption", () => {
  it("No old JSON guard remains in the command modules", async () => {
    const sites = [
      ["automations.ts", 7],
      ["config.ts", 1],
      ["devices.ts", 6],
      ["energy.ts", 1],
      ["logs.ts", 1],
      ["rooms.ts", 8],
      ["state.ts", 4],
      ["walls.ts", 5],
      ["weather.ts", 1],
    ] as const;

    for (const [file, count] of sites) {
      const source = await readFile(join(import.meta.dir, `../src/commands/${file}`), "utf-8");
      // The old guard printed pretty JSON inside `if (json) { ... }`; compact per-line log
      // JSON and the human wall config print are intentionally not guards.
      expect(source).not.toMatch(/if \(json\) \{[^}]*JSON\.stringify\([^)]*null,\s*2\)/);
      const guards = source.match(/if \(outputJson\(json, [^)]+\)\) return;/g) ?? [];
      expect(guards).toHaveLength(count);
    }
  });
});

describe("outputJson scope", () => {
  it("The helper is absent from shared and core", async () => {
    for (const dir of [
      join(REPO_ROOT, "packages/shared/src"),
      join(REPO_ROOT, "packages/core/src"),
    ]) {
      for (const file of await sourceFiles(dir)) {
        expect(file.text, file.path).not.toContain("outputJson");
      }
    }

    // Barrel files live inside the scanned directories, but pin the check to the
    // two barrels named by the spec as well.
    for (const barrel of [
      join(REPO_ROOT, "packages/shared/src/index.ts"),
      join(REPO_ROOT, "packages/core/src/index.ts"),
    ]) {
      const text = await readFile(barrel, "utf-8");
      expect(text, barrel).not.toContain("outputJson");
    }

    const inventory = await readFile(join(REPO_ROOT, "scripts/contract-inventory.json"), "utf-8");
    expect(inventory).not.toContain("outputJson");

    // Inside the CLI the only declaration site is the format module.
    const declarations = (await sourceFiles(join(REPO_ROOT, "packages/cli/src"))).filter((file) =>
      file.text.includes("export function outputJson"),
    );
    expect(declarations.map((file) => file.path)).toEqual([
      join(REPO_ROOT, "packages/cli/src/format.ts"),
    ]);
  });
});

describe("outputJson command interface", () => {
  it("The CLI entry point needs no edit", async () => {
    const source = await readFile(join(import.meta.dir, "../src/index.ts"), "utf-8");

    // One `--json` parse branch, and the helper is not referenced by the entry point.
    expect(source.match(/arg === "--json"/g) ?? []).toHaveLength(1);
    expect(source).not.toContain("outputJson");

    // Every handler that accepts a JSON flag still receives it as the final argument.
    const handlersWithoutJson = new Set([
      "addConfig",
      "getActiveTarget",
      "main",
      "pairNanoleaf",
      "removeConfig",
      "resolveClient",
      "runCommand",
      "runDashboard",
      "switchConfig",
    ]);

    const callPattern = /await ([A-Za-z_$][\w$]*)\(/g;
    let checked = 0;
    let match: RegExpExecArray | null = callPattern.exec(source);
    while (match !== null) {
      const name = match[1] as string;
      const openIndex = match.index + match[0].length - 1;
      let depth = 0;
      let closeIndex = -1;
      for (let i = openIndex; i < source.length; i++) {
        if (source[i] === "(") depth++;
        else if (source[i] === ")") {
          depth--;
          if (depth === 0) {
            closeIndex = i;
            break;
          }
        }
      }
      if (closeIndex !== -1 && !handlersWithoutJson.has(name)) {
        const args = source
          .slice(openIndex + 1, closeIndex)
          .trim()
          .replace(/,$/, "")
          .trim();
        expect(args.endsWith("json"), `${name} must pass json last`).toBe(true);
        checked++;
      }
      match = callPattern.exec(source);
    }
    expect(checked).toBeGreaterThanOrEqual(34);
  });
});

describe("outputJson non-guard serialization", () => {
  it("Non-guard serialization stays direct", async () => {
    const config = await readFile(join(import.meta.dir, "../src/config.ts"), "utf-8");
    expect(config).toContain('writeFile(CONFIG_PATH, JSON.stringify(config, null, 2), "utf-8")');
    expect(config).not.toContain("outputJson");

    const walls = await readFile(join(import.meta.dir, "../src/commands/walls.ts"), "utf-8");
    expect(walls).toContain("console.log(JSON.stringify(wall.config, null, 2));");
    expect(walls).not.toContain("outputJson(json, wall.config)");

    const logs = await readFile(join(import.meta.dir, "../src/commands/logs.ts"), "utf-8");
    expect(logs).toContain("console.log(JSON.stringify(entry));");
    expect(logs).not.toContain("outputJson(json, entry)");
  });
});

describe("outputJson changeset", () => {
  it("scopes the CLI outputJson changeset to @ts-ha/cli", async () => {
    const changesetPath = join(import.meta.dir, "../../../.changeset/calm-otters-unify-output.md");
    // `changeset version` deletes the file after folding its summary into the changelog.
    try {
      await stat(changesetPath);
    } catch {
      return;
    }
    const contents = await readFile(changesetPath, "utf-8");
    const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(contents);
    expect(frontMatter?.[1]?.trim()).toBe('"@ts-ha/cli": patch');
    expect(contents).toContain("outputJson");
    expect(contents).toContain("no output-byte change");
  });
});
