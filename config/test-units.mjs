import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TestExecutor } from "../tests/utils/src/TestExecutor.ts";

// One pool serves every unit package, so a package with few cases leaves no
// worker idle. E2E has its own entry and cells.
const tests = fileURLToPath(new URL("../tests/", import.meta.url));
await TestExecutor.main(
  fs
    .readdirSync(tests)
    .filter((name) => name.startsWith("test-") && name !== "test-e2e")
    .map((name) => path.join(tests, name))
    .map((directory) => ({
      directory,
      location: path.join(directory, "src", "features"),
    })),
);
refuseClockLoops();

// The unit guard ends no timer by time, but it cannot see a loop that asks the
// clock whether to go on. This finds one whose condition asks it, not one that
// asks in its body. `passClock` is the one such loop, and it waits for the
// order of two clocks, not for a period.
function refuseClockLoops() {
  const { status, stdout, stderr } = spawnSync(
    "git",
    [
      "grep", "-nE",
      String.raw`(while|for) *\(.*(\.now\(\)|hrtime)`,
      "--", "*.ts", "*.cjs", "*.mjs",
      ":(exclude)test-e2e/", ":(exclude)utils/src/internal/passClock.ts",
    ],
    { cwd: tests, encoding: "utf8" },
  );
  if (status === 1) return;
  console.error(
    status === 0
      ? `A unit case must not wait for real time:\n${stdout}`
      : `The search for clock loops in unit cases failed: ${stderr}`,
  );
  process.exitCode = 1;
}
