import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { BuildTiming } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the Program files report a native host writes for a watch build
 * stays out of the user's repository when TEMP points inside it (#1888).
 *
 * The report file was placed below `os.tmpdir()`, so a TEMP inside the
 * repository received `ttsc-program-files-*.txt` while the host ran, and kept
 * it when the build was killed, where git lists it as untracked.
 *
 * 1. Point TEMP, TMP and TMPDIR at a directory inside a marked project, and run a
 *    host build that reports its Program files: the host sees a report path
 *    outside the project, and the project's temp directory stays empty.
 * 2. The report still reaches the result as the build's membership.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual BuildExecution.runNativePluginCommand against a script host that records the report path it was given and lists the project's temp directory while it runs.
 * @evidence contracts/testing.md#independent-expectations The project, its marker and the redirected TEMP are authored, so whether the report path lies inside the project follows from the fixture alone.
 * @evidence contracts/testing.md#distinguishing-cases A report placed below the redirected TEMP lies inside the project and is seen by the host's listing; one the shared selector places lies outside it.
 * @evidence contracts/testing.md#execution-ownership One source unit runs a temporary script host through Node in its own temporary project and restores the process temp variables; no native compiler or Go build starts.
 */
export function test_native_plugin_command_keeps_the_program_files_report_out_of_the_project(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-plugin-report-placement-"),
  );
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  fs.writeFileSync(path.join(root, "tsconfig.json"), "{}");
  const temp = path.join(root, "tmp");
  fs.mkdirSync(temp);
  const source = path.join(root, "src", "main.ts");
  const seen = path.join(root, "seen.json");
  const host = path.join(root, "host.mjs");
  fs.writeFileSync(
    host,
    [
      'import fs from "node:fs";',
      "const report = process.env.TTSC_PROGRAM_FILES;",
      `if (report) fs.writeFileSync(report, ${JSON.stringify(source)} + "\\n");`,
      `fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ report: report ?? null, temp: fs.readdirSync(${JSON.stringify(temp)}) }));`,
      "",
    ].join("\n"),
  );
  const compiler = path.join(root, "compiler", "tsc");
  fs.mkdirSync(path.dirname(compiler));
  fs.writeFileSync(compiler, "");
  const execution = BuildExecution.resolveExecutionContext({
    cwd: root,
    plugins: false,
    binary: compiler,
  });
  const plugin: ITtscLoadedNativePlugin = {
    binary: host,
    config: { transform: "@unit/host" },
    kind: "executable",
    name: "host",
    source: root,
    stage: "transform",
  };

  const names = ["TEMP", "TMP", "TMPDIR"] as const;
  const previous = names.map((name) => process.env[name]);
  let result: ReturnType<typeof BuildExecution.runNativePluginCommand>;
  try {
    for (const name of names) process.env[name] = temp;
    result = BuildExecution.runNativePluginCommand(
      plugin,
      ["build"],
      {
        cwd: root,
        env: { ...process.env },
        plugins: false,
        reportProgramFiles: true,
      },
      execution,
      "ttsc.build",
      BuildTiming.createBuildTiming({}),
      "host time",
    );
  } finally {
    names.forEach((name, index) => {
      const value = previous[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
  assert.equal(result.status, 0, result.stderr);
  const observed = JSON.parse(fs.readFileSync(seen, "utf8")) as {
    report: string | null;
    temp: string[];
  };

  // 1. The report lies outside the project, and nothing reached its TEMP.
  assert.ok(observed.report !== null, "the host was asked for a report");
  const relative = path.relative(
    root,
    fs.realpathSync.native(path.dirname(observed.report)),
  );
  assert.ok(
    relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative),
    `the report lies outside the project: ${observed.report}`,
  );
  assert.deepEqual(
    observed.temp,
    [],
    "nothing was written into the project's TEMP",
  );
  assert.deepEqual(fs.readdirSync(temp), []);

  // 2. The report is still the build's membership.
  assert.deepEqual(result.programFiles, [source]);
}
