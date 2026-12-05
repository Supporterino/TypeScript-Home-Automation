import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

interface InventoryEntry {
  name: string;
  kind: string;
  definedIn: string;
  consumers?: readonly string[];
}

function isInventoryEntry(value: unknown): value is InventoryEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    "kind" in value &&
    typeof value.kind === "string" &&
    "definedIn" in value &&
    typeof value.definedIn === "string"
  );
}

async function readInventory(): Promise<readonly InventoryEntry[]> {
  const raw: unknown = JSON.parse(
    await readFile(join(REPO_ROOT, "scripts", "contract-inventory.json"), "utf8"),
  );
  if (
    typeof raw !== "object" ||
    raw === null ||
    !("contracts" in raw) ||
    !Array.isArray(raw.contracts) ||
    !raw.contracts.every(isInventoryEntry)
  ) {
    throw new Error("scripts/contract-inventory.json is not a valid contract inventory");
  }
  return raw.contracts;
}

describe("capabilitySchema contract inventory", () => {
  it("keeps the schema a runtime companion with exactly one definition site", async () => {
    const contracts = await readInventory();
    const entries = contracts.filter((entry) => entry.name === "capabilitySchema");

    expect(entries).toEqual([
      {
        name: "capabilitySchema",
        kind: "const",
        definedIn: "packages/shared/src/capabilities-schema.ts",
        consumers: ["core"],
      },
    ]);

    const source = await readFile(
      join(REPO_ROOT, "packages", "shared", "src", "capabilities-schema.ts"),
      "utf8",
    );
    expect(source).toContain("export const capabilitySchema");
  });
});
