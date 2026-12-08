import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { BuildTiming } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a watch build that runs a native plugin host reports the Program
 * files the host wrote, so the watch lists no Program after it (#1865).
 *
 * A transform or typia host ran the build without telling the watch which files
 * its Program held, and the watch listed the whole Program again after every
 * edit.
 *
 * 1. Run a host build with `reportProgramFiles`: the host receives the report path
 *    and the project, and the result carries the files it wrote; the report
 *    file is removed.
 * 2. Run it without `reportProgramFiles`: the host receives no report path, even
 *    one its own environment carried, and the result carries no files.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual BuildExecution.runNativePluginCommand against a script host that records its environment and writes the report it was asked for.
 * @evidence contracts/testing.md#independent-expectations The script writes literal paths, which the result must carry resolved; the project is the execution's config.
 * @evidence contracts/testing.md#distinguishing-cases A build with and without the request separates a reported membership from none, and an inherited report path must not reach a host nobody asked.
 * @evidence contracts/testing.md#execution-ownership One source unit runs a temporary script host through Node in its own temporary project; no native compiler or Go build starts.
 */
export function test_native_plugin_command_reports_the_hosts_program_files(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-plugin-program-files-"),
  );
  fs.writeFileSync(path.join(root, "tsconfig.json"), "{}");
  const source = path.join(root, "src", "main.ts");
  const seen = path.join(root, "seen.json");
  const host = path.join(root, "host.mjs");
  fs.writeFileSync(
    host,
    [
      'import fs from "node:fs";',
      "const report = process.env.TTSC_PROGRAM_FILES;",
      "const config = process.env.TTSC_PROGRAM_FILES_CONFIG;",
      `fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ report: report ?? null, config: config ?? null }));`,
      `if (report) fs.writeFileSync(report, ${JSON.stringify(source)} + "\\n");`,
      "",
    ].join("\n"),
  );
  const execution = BuildExecution.resolveExecutionContext({
    cwd: root,
    plugins: false,
    binary: process.execPath,
  });
  const plugin: ITtscLoadedNativePlugin = {
    binary: host,
    config: { transform: "@unit/host" },
    kind: "executable",
    name: "host",
    source: root,
    stage: "transform",
  };
  const run = (reportProgramFiles: boolean) => {
    const result = BuildExecution.runNativePluginCommand(
      plugin,
      ["build"],
      {
        cwd: root,
        env: { ...process.env, TTSC_PROGRAM_FILES: path.join(root, "x") },
        plugins: false,
        ...(reportProgramFiles ? { reportProgramFiles } : {}),
      },
      execution,
      "ttsc.build",
      BuildTiming.createBuildTiming({}),
      "host time",
    );
    const environment = JSON.parse(fs.readFileSync(seen, "utf8")) as {
      config: string | null;
      report: string | null;
    };
    return { environment, result };
  };

  // 1. A requested report becomes the result's membership.
  const reported = run(true);
  assert.equal(reported.result.status, 0, reported.result.stderr);
  assert.equal(reported.environment.config, execution.tsconfig);
  assert.ok(reported.environment.report !== null);
  assert.deepEqual(reported.result.programFiles, [source]);
  assert.equal(fs.existsSync(reported.environment.report!), false);

  // 2. Without the request, no report path reaches the host.
  const plain = run(false);
  assert.deepEqual(plain.environment, { config: null, report: null });
  assert.equal(plain.result.programFiles, undefined);
}
