import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
 * 1. In a child process whose TEMP, TMP and TMPDIR name a directory inside a
 *    marked project, run a host build that reports its Program files: the host
 *    sees a report path outside the project, and that directory stays empty.
 * 2. The report still reaches the result as the build's membership.
 *
 * @evidence contracts/testing.md#behavioral-verification A child Node process loads the actual BuildExecution source through the unit loader and calls runNativePluginCommand against a script host that records the report path it was given and lists the project's temp directory while it runs.
 * @evidence contracts/testing.md#independent-expectations The project, its marker and the child's TEMP are authored, so whether the report path lies inside the project follows from the fixture alone.
 * @evidence contracts/testing.md#distinguishing-cases A report placed below the child's TEMP lies inside the project and is seen by the host's listing; one the shared selector places lies outside it.
 * @evidence contracts/testing.md#execution-ownership One source unit runs the coordinator in a child Node process that receives the temp variables as its environment, so this process's environment is untouched; the script host runs through Node and no native compiler or Go build starts.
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
  const plugin: ITtscLoadedNativePlugin = {
    binary: host,
    config: { transform: "@unit/host" },
    kind: "executable",
    name: "host",
    source: root,
    stage: "transform",
  };
  const productSource = (relative: string): string =>
    fileURLToPath(
      new URL(`../../../../../packages/ttsc/src/${relative}`, import.meta.url),
    );
  const loader = new URL(
    "../../../../../config/register-unit-loader.mjs",
    import.meta.url,
  ).href;
  // The coordinator runs in a child whose TEMP, TMP and TMPDIR are the
  // project's directory, so its own temp selection reads them as inputs.
  const script = [
    `const { BuildExecution } = require(${JSON.stringify(productSource("compiler/internal/build/BuildExecution.ts"))});`,
    `const { BuildTiming } = require(${JSON.stringify(productSource("compiler/internal/build/BuildTiming.ts"))});`,
    `const execution = BuildExecution.resolveExecutionContext({ cwd: ${JSON.stringify(root)}, plugins: false, binary: ${JSON.stringify(compiler)} });`,
    `const result = BuildExecution.runNativePluginCommand(${JSON.stringify(plugin)}, ["build"], { cwd: ${JSON.stringify(root)}, env: { ...process.env }, plugins: false, reportProgramFiles: true }, execution, "ttsc.build", BuildTiming.createBuildTiming({}), "host time");`,
    "process.stdout.write(JSON.stringify({ status: result.status, stderr: result.stderr, programFiles: result.programFiles }));",
  ].join("\n");
  const run = childProcess.spawnSync(
    process.execPath,
    ["--import", loader, "-e", script],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp },
      maxBuffer: 1024 * 1024 * 64,
      timeout: 120_000,
      killSignal: "SIGKILL",
      windowsHide: true,
    },
  );
  assert.equal(run.error, undefined);
  assert.equal(run.signal, null, run.stderr);
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout) as {
    status: number;
    stderr: string;
    programFiles?: string[];
  };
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
