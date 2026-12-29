import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TestExecutor } from "../tests/utils/src/TestExecutor.ts";
import { findClockLoops } from "./findClockLoops.ts";
import { judgeUnitCoverage } from "./judgeUnitCoverage.ts";
import { measureScriptCoverage } from "./measureScriptCoverage.ts";
import { compileSource } from "./register-unit-loader.mjs";

// One pool serves every unit package, so a package with few cases leaves no
// worker idle. E2E has its own entry and cells.
const tests = fileURLToPath(new URL("../tests/", import.meta.url));
// With TTSC_CI_COVERAGE, Node lets V8 count what each worker and thread runs and
// writes the counts here as they end. The workers get this process's environment.
const counts = process.env.TTSC_CI_COVERAGE
  ? fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-unit-coverage-"))
  : undefined;
if (counts !== undefined) process.env.NODE_V8_COVERAGE = counts;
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
if (counts !== undefined)
  try {
    judgeCoverage(counts);
  } finally {
    fs.rmSync(counts, { force: true, recursive: true });
  }

// Holds each package to its limit in unit-coverage.json. A run that already
// failed only shows its coverage, and its exit code stays.
function judgeCoverage(folder) {
  const root = path.dirname(tests);
  const { packages, foreign } = measureScriptCoverage(
    listSources(root),
    readRuns(folder),
  );
  const limits = JSON.parse(
    fs.readFileSync(new URL("./unit-coverage.json", import.meta.url), "utf8"),
  );
  const { report, failures } = judgeUnitCoverage(
    packages,
    process.exitCode ? undefined : limits.typescript,
  );
  console.log(report.join("\n"));
  if (foreign)
    console.log(`  ${foreign} runs of a source in another compiled form`);
  for (const failure of failures) console.error(failure);
  if (failures.length) process.exitCode = 1;
}

// Every tracked source of the packages, also one that no unit imports.
function* listSources(root) {
  const { status, stdout, stderr } = spawnSync(
    "git",
    [
      "ls-files",
      "-z",
      "--",
      ":(glob)packages/*/src/**/*.ts",
      ":(glob)packages/*/src/**/*.tsx",
      ":(glob)packages/*/src/**/*.mts",
      ":(glob)packages/*/src/**/*.cts",
      ":(exclude)*.d.ts",
      ":(exclude)*.d.mts",
      ":(exclude)*.d.cts",
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (status !== 0)
    throw new Error(`The search for the sources failed: ${stderr}`);
  for (const file of stdout.split("\0").filter(Boolean)) {
    const location = path.join(root, file);
    const owner = file.split("/").slice(0, 2).join("/");
    yield { owner, file, location, text: compileSource(location) };
  }
}

// One report at a time, because each names every script of its process.
function* readRuns(folder) {
  const names = fs.readdirSync(folder).filter((name) => name.endsWith(".json"));
  if (names.length === 0) throw new Error("No unit worker left its counts");
  for (const name of names)
    yield JSON.parse(fs.readFileSync(path.join(folder, name), "utf8")).result;
}

// The unit guard ends no timer by time, but it cannot see a loop that asks the
// clock whether to go on. `passClock` is the one such loop, and it waits for the
// order of two clocks, not for a period. Only the files that name a clock are
// parsed.
function refuseClockLoops() {
  const { status, stdout, stderr } = spawnSync(
    "git",
    [
      "--no-optional-locks",
      "grep",
      "-lE",
      String.raw`(Date|performance)\.now|(^|[^[:alnum:]_])now *\(|hrtime|uptime|Date *\(|new Date`,
      "--",
      "*.ts",
      "*.tsx",
      "*.cjs",
      "*.cts",
      "*.mjs",
      "*.mts",
      ":(exclude)test-e2e/",
      ":(exclude)utils/src/internal/passClock.ts",
    ],
    { cwd: tests, encoding: "utf8" },
  );
  if (status === 1) return;
  if (status !== 0) {
    console.error(`The search for clocks in unit cases failed: ${stderr}`);
    process.exitCode = 1;
    return;
  }
  const loops = stdout
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap((file) =>
      findClockLoops(file, fs.readFileSync(path.join(tests, file), "utf8")),
    );
  if (loops.length === 0) return;
  console.error(
    `A unit case must not wait for real time:\n${loops.join("\n")}`,
  );
  process.exitCode = 1;
}
