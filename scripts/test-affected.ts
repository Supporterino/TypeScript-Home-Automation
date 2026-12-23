#!/usr/bin/env bun
/**
 * Runs the test suites for the workspace packages touched by the given changed
 * file paths. Accepts file arguments (as passed by Loomwright's testAffected
 * gate); an empty list falls back to every package that has tests.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const BUN = process.execPath;
const PACKAGES = ["shared", "core", "web-ui", "cli"];

function affectedPackages(files: string[]): string[] {
  const matched = new Set<string>();
  for (const file of files) {
    const parts = file.replace(/\\/g, "/").split("/");
    if (parts[0] === "packages" && parts[1] !== undefined && PACKAGES.includes(parts[1])) {
      matched.add(parts[1]);
    }
  }
  if (matched.size === 0) {
    return PACKAGES.filter((pkg) => existsSync(join(ROOT, "packages", pkg, "tests")));
  }
  return PACKAGES.filter((pkg) => matched.has(pkg));
}

function main(): number {
  const packages = affectedPackages(process.argv.slice(2));
  for (const pkg of packages) {
    const cwd = join(ROOT, "packages", pkg);
    if (!existsSync(join(cwd, "tests"))) continue;
    console.log(`[test:affected] packages/${pkg}`);
    const result = spawnSync(BUN, ["test", "--conditions=development"], {
      stdio: "inherit",
      cwd,
    });
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

process.exit(main());
