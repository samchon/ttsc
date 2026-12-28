import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkPerformanceSetup } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceSetup.ts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a workspace file receives the exact path of a tarball (#3673).
 *
 * 1. Name the tarball folder with characters that a replacement string expands.
 * 2. Rewrite a workspace file that holds the paths of an earlier run.
 * 3. Read the file.
 *
 * @evidence contracts/testing.md#behavioral-verification The setup rewrites a real file, and the package manager reads the paths in it.
 * @evidence contracts/testing.md#independent-expectations Both entries must name the packed files in the configured folder, as the system spells it.
 * @evidence contracts/testing.md#distinguishing-cases An expanded `$&` would repeat the old path. The unrelated entry must stay.
 * @evidence contracts/testing.md#execution-ownership The case owns the file and packs and installs nothing.
 */
export function test_benchmark_tarball_paths_stay_literal(): void {
  const tarballRoot = path.join(path.sep, "work $& $1", "ttsc-tgz");
  const setup = new TtscBenchmarkPerformanceSetup({
    paths: { tarballRoot },
    version: { ttsc: "1.0.0" },
  } as unknown as TtscBenchmarkPerformanceSetup.IOptions);
  const file = path.join(TestProject.tmpdir("tarballs-"), "workspace.yaml");
  fs.writeFileSync(
    file,
    [
      "ttsc: file:/old/ttsc-tgz/ttsc-0.9.0.tgz",
      "lint: /old/ttsc-tgz/ttsc-lint-0.9.0.tgz",
      "vue: 3.0.0",
    ].join("\n"),
  );
  // Installing would start the package manager, so the case enters here.
  setup["rewriteTextTarballs"](file, [
    { dir: "ttsc", file: "ttsc-1.0.0.tgz", name: "ttsc" },
    { dir: "lint", file: "ttsc-lint-1.0.0.tgz", name: "@ttsc/lint" },
  ]);
  assert.equal(
    fs.readFileSync(file, "utf8"),
    [
      `ttsc: file:${path.join(tarballRoot, "ttsc-1.0.0.tgz")}`,
      `lint: file:${path.join(tarballRoot, "ttsc-lint-1.0.0.tgz")}`,
      "vue: 3.0.0",
    ].join("\n"),
    "a dollar sign of the path was expanded",
  );
}
