import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceProcess } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceProcess.ts";

/**
 * Verifies a linter receives thousands of files on every platform (#3695).
 *
 * 1. Quote a path whose characters a POSIX shell expands.
 * 2. Build the POSIX process of a step with 6,000 files, and measure its longest
 *    argument.
 * 3. Build the Windows process of a small step, and a step without files.
 *
 * @evidence contracts/testing.md#behavioral-verification The benchmark starts every measured step with this program and these arguments.
 * @evidence contracts/testing.md#independent-expectations Linux documents 131,072 bytes as the limit of one argument, and POSIX expands nothing between single quotes.
 * @evidence contracts/testing.md#distinguishing-cases The files together exceed the limit and no single one does. Windows and a step without files keep one command text.
 * @evidence contracts/testing.md#execution-ownership The case builds arguments and starts no process.
 */
export function test_benchmark_lint_steps_pass_each_file_alone(): void {
  const runtime = new TtscBenchmarkPerformanceProcess({
    tsconfigFiles: "",
    verbose: false,
  });
  assert.equal(
    runtime.quote("/work/$HOME/it's", "linux"),
    `'/work/$HOME/it'\\''s'`,
    "a shell expands the quoted path",
  );
  assert.equal(runtime.quote("C:/a b", "win32"), `"C:/a b"`);

  const files = Array.from(
    { length: 6_000 },
    (_, index) => `/work/src/vs/workbench/contrib/$feature/${index}.ts`,
  );
  const posix = TtscBenchmarkPerformanceProcess.invocation(
    { cmd: "eslint --quiet", files },
    "linux",
  );
  assert.equal(posix.shell, false);
  assert.deepEqual(posix.arguments, [
    "-c",
    'eslint --quiet "$@"',
    "sh",
    ...files,
  ]);
  assert.ok(
    files.join(" ").length > 131_072 &&
      posix.arguments.every((argument) => argument.length < 131_072),
    "one argument holds every file",
  );

  assert.deepEqual(
    TtscBenchmarkPerformanceProcess.invocation(
      { cmd: "eslint", files: ["C:/a b.ts", "C:/c.ts"] },
      "win32",
    ),
    { file: `eslint "C:/a b.ts" "C:/c.ts"`, arguments: [], shell: true },
  );
  assert.deepEqual(
    TtscBenchmarkPerformanceProcess.invocation(
      { cmd: "tsc -p tsconfig.json", files: [] },
      "linux",
    ),
    { file: "tsc -p tsconfig.json", arguments: [], shell: true },
  );
}
