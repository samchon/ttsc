import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { normalizeBuildOutput } from "../../../../../packages/ttsc/src/compiler/internal/build/normalizeBuildOutput";
import { createWorkspaceProjectChecks } from "../../../../../packages/ttsc/src/launcher/internal/createWorkspaceProjectChecks";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies one compiler report for a source error shared by several projects.
 * Each result uses the originating project's relative filenames.
 *
 * 1. Report the same source error from the consumer and two delegated checks.
 * 2. Add another shared error, errors with different details, a global error and a
 *    lint finding to the delegated reports.
 * 3. Verify diagnostics, rendered output and status in both check lanes.
 * 4. Fail the consumer, a delegated project, both and neither.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs synchronous and asynchronous workspace completion through their production hooks with supplied check results and verifies the resulting reports, output and status.
 * @evidence contracts/testing.md#independent-expectations Authored compiler output identifies the same file from three project directories. The expected codes and report counts follow the intended one-per-error rule.
 * @evidence contracts/testing.md#distinguishing-cases Consumer and delegated duplicates, identical and divergent related message chains with indented source gutters, compact output followed by gutter-shaped logs, repeated global errors, a lint finding and a unique type error distinguish suppression from filtering whole checks or files. A multi-file summary is replaced after suppression.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner executes the named export. It uses real directory paths with prepared compiler output and starts no compiler or watch process.
 */
export async function test_workspace_checks_report_shared_type_errors_once(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-errors-"),
  );
  const consumer = path.join(root, "tsconfig.json");
  const [first, second] = ["first", "second"].map((name) =>
    path.join(root, "packages", name, "tsconfig.json"),
  ) as [string, string];
  for (const config of [consumer, first, second]) {
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, "{}");
  }
  fs.mkdirSync(path.join(root, "packages", "shared"));
  fs.writeFileSync(path.join(root, "packages", "shared", "index.ts"), "");

  const shared = (filename: string) =>
    `${filename}:1:7 - error TS2322: Type 'string' is not assignable to type 'number'.\n\n1 const wrong: number = '';\n        ~~~~~\n\n`;
  const imported = "../shared/index.ts";
  const delegated = `${imported}:2:12 - error TS2304: Cannot find name 'absent'.\n`;
  const lint = `${imported}:2:12 - warning TS11966: [no-var] Use 'let' or 'const'.\n`;
  const unique = `${imported}:3:12 - error TS7006: Parameter 'value' implicitly has an 'any' type.\n`;
  const contextual = (line: number, type: string) =>
    `${imported}:${line}:12 - error TS2345: Argument is not assignable.\n\n${line} action(value);\n    ~~~~~~~\n\n  ${imported}:${line + 1}:12 - The parameter is declared here.\n  Expected ${type}.\n    ${line + 1} function action(value: T) {}\n                      ~~~~~\n\n`;
  const compact = (separator: string) =>
    `${imported}(6,12): error TS2307: Cannot find module 'absent'.\n${separator}    5 independent tool output\n      ~~~~~\n`;
  const global = "error TS5052: Option 'strictNullChecks' is required.\n";
  const summary = (errors: number) =>
    `\nFound ${errors} errors in 2 files.\n\nErrors  Files\n     1  index.ts:1\n     1  other.ts:1\n\n`;
  const rootResult = {
    ...normalizeBuildOutput(
      { status: 1, stderr: shared("packages/shared/index.ts"), stdout: "" },
      root,
    ),
    workspaceConfigs: [first, second],
  };
  const check = (config: string): TtscBuildResult =>
    normalizeBuildOutput(
      {
        status: 1,
        stderr:
          shared(imported) +
          delegated +
          (config === first
            ? lint + contextual(4, "string")
            : unique + contextual(4, "number")) +
          contextual(7, "boolean") +
          compact(config === first ? "" : "\n") +
          global +
          summary(config === first ? 6 : 7),
        stdout: config === second ? "ttsc: independent output\r\n" : "",
      },
      path.dirname(config),
    );

  const results = await Promise.all([
    BuildExecution.completeWorkspaceChecks(
      rootResult,
      rootResult,
      { checkWorkspaceProjects: createWorkspaceProjectChecks({}, check) },
      consumer,
    ),
    BuildExecution.completeWorkspaceChecksAsync(
      rootResult,
      rootResult,
      {
        checkWorkspaceProjectsAsync: createWorkspaceProjectChecks.async(
          async (config) => check(config),
        ),
      },
      consumer,
    ),
  ]);
  for (const result of results) {
    assert.equal(result.status, 1);
    assert.equal(result.stderr.match(/Expected boolean\./g)?.length, 1);
    assert.equal(result.stderr.match(/independent tool output/g)?.length, 2);
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => diagnostic.code),
      [2322, 2304, 11966, 2345, 2345, 2307, 5052, 7006, 2345, 2307, 5052],
    );
    assert.equal(result.stderr.match(/TS2322/g)?.length, 1);
    assert.equal(result.stderr.match(/TS2304/g)?.length, 1);
    assert.equal(result.stderr.match(/const wrong/g)?.length, 1);
    assert.ok(result.stderr.includes(`ttsc: ${first}\n${delegated}${lint}`));
    assert.ok(result.stderr.includes(`ttsc: ${second}\n${unique}`));
    assert.equal(result.stderr.match(/Found 5 errors\./g)?.length, 1);
    assert.equal(result.stderr.match(/Found 4 errors\./g)?.length, 1);
    assert.doesNotMatch(result.stderr, /Errors  Files/);
    assert.match(result.stderr, /Expected string\./);
    assert.match(result.stderr, /Expected number\./);
    assert.equal(
      result.stdout,
      `ttsc: ${second}\nttsc: independent output\r\n`,
    );
  }

  // A project another one checks fails the build as its own errors would.
  const ended = (status: number): TtscBuildResult => ({
    diagnostics: [],
    status,
    stderr: "",
    stdout: "",
    workspaceConfigs: [first],
  });
  for (const [own, other, status] of [
    [0, 0, 0],
    [0, 3, 3],
    [2, 0, 2],
    [2, 3, 2],
  ] as const) {
    const options = { checkWorkspaceProjects: () => ended(other) };
    for (const result of [
      BuildExecution.completeWorkspaceChecks(
        ended(own),
        ended(own),
        options,
        consumer,
      ),
      await BuildExecution.completeWorkspaceChecksAsync(
        ended(own),
        ended(own),
        options,
        consumer,
      ),
    ])
      assert.equal(result.status, status, `${own} beside ${other}`);
  }
}
