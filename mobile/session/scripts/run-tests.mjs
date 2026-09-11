// Cross-platform test runner.
//
// `node --test tests/*.test.js` relies on shell globbing (missing on
// Windows) and bare directory arguments behave inconsistently across
// Node versions, so we hand node --test an explicit file list instead.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const testDir = join(process.cwd(), "tests");
const files = readdirSync(testDir)
  .filter((name) => name.endsWith(".test.js"))
  .sort()
  .map((name) => join(testDir, name));

if (files.length === 0) {
  console.error("No *.test.js files found in tests/");
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--test", ...files], {
  stdio: "inherit",
});
process.exit(result.status ?? 1);
