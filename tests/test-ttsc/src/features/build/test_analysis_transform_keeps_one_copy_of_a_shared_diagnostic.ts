import assert from "node:assert/strict";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { BuildTiming } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import { normalizeBuildOutput } from "../../../../../packages/ttsc/src/compiler/internal/build/normalizeBuildOutput";
import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies analysis preserves independent output and reports an identical
 * compiler diagnostic from the check and transform phases once.
 *
 * 1. Give the compiler a successful check result with a source warning.
 * 2. Run a native analysis command that repeats the warning and reports a separate
 *    error with a nonzero exit.
 * 3. Require one warning and one error in structured and rendered output.
 *
 * @evidence contracts/testing.md#behavioral-verification The selected transform command runs as a real child of the production analysis phase. The assertion covers the returned status, structured findings and the captured streams, including independent output.
 * @evidence contracts/testing.md#independent-expectations Authored check and transform output share exactly one source report and define the transform's unique error and exit status independently.
 * @evidence contracts/testing.md#distinguishing-cases The same warning in two phases is reported once, while the transform's distinct error, stdout and failing exit remain.
 * @evidence contracts/testing.md#execution-ownership The test runner owns the temporary project and the production native dispatch waits for the Node child. No installed transform plugin or watch process is required.
 */
export function test_analysis_transform_keeps_one_copy_of_a_shared_diagnostic(): void {
  const warning = "main.ts:1:14 - warning TS6196: Unused declaration.\n";
  const error = "main.ts:2:19 - error TS2345: Invalid transform argument.\n";
  const root = TestProject.createProject({
    "tsconfig.json": JSON.stringify({ files: ["main.ts"] }),
    "main.ts": "export const x = 1;\nexport const y = 2;\n",
    check: [
      `process.stderr.write(${JSON.stringify(warning + error)});`,
      'process.stdout.write("transform output\\n");',
      "process.exitCode = 3;",
    ].join("\n"),
  });
  const options = {
    binary: resolveTsgo({ cwd: process.cwd() }).binary,
    cwd: root,
    emit: false,
    plugins: false as const,
  };
  const execution = BuildExecution.resolveExecutionContext(options);
  const result = BuildExecution.runAnalysisTransformHosts(
    options,
    {
      ...execution,
      nativePlugins: [
        {
          binary: process.execPath,
          config: { transform: "probe" },
          kind: "executable",
          source: root,
          stage: "transform",
        },
      ],
    },
    normalizeBuildOutput({ status: 0, stderr: warning, stdout: "" }, root),
    BuildTiming.createBuildTiming(options),
  );
  assert.ok(result);
  assert.equal(result.status, 3);
  assert.deepEqual(
    result.diagnostics.map(({ code }) => code),
    [6196, 2345],
  );
  assert.equal(result.stderr, warning + error);
  assert.equal(result.stdout, "transform output\n");
}
