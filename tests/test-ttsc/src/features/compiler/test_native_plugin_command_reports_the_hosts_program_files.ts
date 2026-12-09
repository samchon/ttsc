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
 * 3. Let the host report a default library by its bundled name, as a Go host does:
 *    the result names the selected compiler's file beside its executable.
 * 4. Let it report a bundled library the compiler lacks: the result carries no
 *    files, so the watch lists the project itself.
 *
 * A host's bundled name once reached the watch resolved as a relative path, and
 * the watch failed on `bundled:/libs/...`.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual BuildExecution.runNativePluginCommand against a script host that records its environment and writes the report it was asked for.
 * @evidence contracts/testing.md#independent-expectations The script writes literal paths, which the result must carry resolved; the project is the execution's config, and a bundled library is the literal file the test placed beside the compiler.
 * @evidence contracts/testing.md#distinguishing-cases A build with and without the request separates a reported membership from none, and an inherited report path must not reach a host nobody asked; a bundled library the compiler has and one it lacks separate translation from withdrawal.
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
      `if (report) fs.writeFileSync(report, (process.env.HOST_PROGRAM_FILES ?? ${JSON.stringify(source)}) + "\\n");`,
      "",
    ].join("\n"),
  );
  // The selected compiler: an executable with its default libraries beside it.
  const compiler = path.join(root, "compiler", "tsc");
  const library = path.join(root, "compiler", "lib.es5.d.ts");
  fs.mkdirSync(path.dirname(compiler));
  fs.writeFileSync(compiler, "");
  fs.writeFileSync(library, "");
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
  const run = (reportProgramFiles: boolean, hostFiles?: readonly string[]) => {
    const result = BuildExecution.runNativePluginCommand(
      plugin,
      ["build"],
      {
        cwd: root,
        env: {
          ...process.env,
          TTSC_PROGRAM_FILES: path.join(root, "x"),
          ...(hostFiles === undefined
            ? {}
            : { HOST_PROGRAM_FILES: hostFiles.join("\n") }),
        },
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

  // 3. A default library the host read from its bundle is the compiler's own.
  const bundled = run(true, ["bundled:///libs/lib.es5.d.ts", source]);
  assert.equal(bundled.result.status, 0, bundled.result.stderr);
  assert.deepEqual(bundled.result.programFiles, [library, source]);

  // 4. A bundled library the compiler lacks withdraws the report.
  const unknown = run(true, ["bundled:///libs/lib.dom.d.ts", source]);
  assert.equal(unknown.result.status, 0, unknown.result.stderr);
  assert.equal(unknown.result.programFiles, undefined);
}
