// tests/node/test-actions-node24.test.ts
// Guard the repository's Node 24 Actions migration against accidental reintroduction
// of the deprecated Node 20 action majors. This is a text-level inventory check:
// it does not parse workflow YAML or prove runner compatibility.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const LEGACY_NODE20_ACTIONS = [
  "actions/checkout@v4",
  "actions/upload-artifact@v4",
  "actions/download-artifact@v4",
  "actions/setup-java@v4",
  "actions/setup-node@v4",
];

test("GitHub workflows do not reintroduce deprecated Node 20 action majors", () => {
  const files = readdirSync(WORKFLOWS)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .sort();
  expect(files.length, "expected workflow files to be present").toBeGreaterThan(0);

  const violations: string[] = [];
  for (const file of files) {
    const source = readFileSync(join(WORKFLOWS, file), "utf-8");
    for (const action of LEGACY_NODE20_ACTIONS) {
      if (source.includes(`uses: ${action}`)) violations.push(`${file}: ${action}`);
    }
  }

  expect(violations, "upgrade the action major without changing workflow behavior").toEqual([]);
});
