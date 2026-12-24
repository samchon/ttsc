import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { BuildTiming } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import { CompilerProgramFiles } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerProgramFiles";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { withoutSystemTemp } from "../../../../utils/src/withoutSystemTemp";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a plugin host receives one exact request, and a build takes its
 * Program files only from a host that ended by itself (#1865, #1888).
 *
 * A host once ran the build without telling the watch which files its Program
 * held, and the watch listed the whole Program again after every edit. Later
 * the report file lay below a TEMP inside the user's repository, and a killed
 * build left it there for git to list.
 *
 * 1. Require the request: the binary, arguments, directory and variables, with
 *    none of the private values its caller inherited.
 * 2. Give each membership a host can write: files, bundled libraries the compiler
 *    has or lacks, nothing, and no report at all. Ask for one list twice, for
 *    another compiler, and after the compiler lost the library.
 * 3. End the host in each way: a failing exit, a signal, a failed start and a
 *    receipt of its own, another process and a broken one.
 * 4. Make every system temp a project: the report lies in the project's private
 *    directory. In every row it is gone afterwards, with the directory that
 *    names this process as its owner.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual BuildExecution.runNativePluginCommand; the launch owner answers its command, writes the report where the request names it and records the request.
 * @evidence contracts/testing.md#independent-expectations Requests, memberships, texts and statuses are literals, and the receipt's key is hashed here from the arguments and variables the driver hashes.
 * @evidence contracts/testing.md#distinguishing-cases A killed host that wrote a report, a failing host, an unasked host with an inherited path and a missing bundled library each separate a membership from none; a foreign receipt separates completion from noise.
 * @evidence contracts/testing.md#execution-ownership One source unit in one temporary project; the command is answered in process and starts nothing.
 */
export function test_native_plugin_command_reports_the_hosts_program_files(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-plugin-program-files-"),
  );
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  fs.writeFileSync(path.join(root, "tsconfig.json"), "{}");
  fs.mkdirSync(path.join(root, "node_modules"));
  const source = path.join(root, "src", "main.ts");
  // The selected compiler has its default libraries beside it.
  const compiler = path.join(root, "compiler", "tsc");
  const library = path.join(root, "compiler", "lib.es5.d.ts");
  fs.mkdirSync(path.dirname(compiler));
  fs.writeFileSync(compiler, "");
  fs.writeFileSync(library, "");
  const host = path.join(root, "host");
  fs.writeFileSync(host, "");
  // Without plugins there is no record store, so the real selection would hash
  // the whole Node executable again for every command below.
  const node = path.join(root, "node");
  const selections: string[] = [];
  const execution = {
    ...BuildExecution.resolveExecutionContext({
      binary: compiler,
      cwd: root,
      plugins: false,
    }),
    edges: {
      node: (_env?: NodeJS.ProcessEnv, cwd?: string) => {
        selections.push(cwd!);
        return node;
      },
    },
  };
  const plugin: ITtscLoadedNativePlugin = {
    binary: host,
    config: { transform: "@unit/host" },
    kind: "executable",
    name: "host",
    source: root,
    stage: "transform",
  };
  const run = (
    answer: (command: answerCommands.ICommand) => answerCommands.IReply & {
      files?: readonly string[];
    },
    selected: {
      args?: readonly string[];
      label?: string;
      report?: boolean;
    } = {},
  ) => {
    const commands: answerCommands.ICommand[] = [];
    const settle = () => {
      assert.equal(commands.length, 1, "one command answers one request");
      const report = commands[0]!.env.TTSC_PROGRAM_FILES;
      if (report !== undefined) {
        const directory = path.dirname(report);
        assert.equal(fs.existsSync(directory), false);
        // A later process reads the owner from the name and collects the
        // directory of a killed one (OwnedTempDirectory).
        assert.match(
          path.basename(directory),
          new RegExp(`^ttsc-program-files-p${process.pid}-[0-9a-f]{8}-`),
        );
      }
      return commands[0]!;
    };
    let result: ReturnType<typeof BuildExecution.runNativePluginCommand>;
    try {
      result = answerCommands(
        (command) => {
          commands.push(command);
          const { files, ...reply } = answer(command);
          if (files !== undefined)
            fs.writeFileSync(
              command.env.TTSC_PROGRAM_FILES!,
              files.map((file) => `${file}\n`).join(""),
            );
          return reply;
        },
        () =>
          BuildExecution.runNativePluginCommand(
            plugin,
            selected.args ?? ["build", "--cwd", root],
            {
              cwd: root,
              env: {
                CALLER: "kept",
                TTSC_BATCH: "stale",
                TTSC_DIAGNOSTICS_COMPLETION_TOKEN: "stale",
                TTSC_PROGRAM_FILES: path.join(root, "stale.txt"),
                TTSC_PROGRAM_FILES_CONFIG: path.join(root, "stale.json"),
                TTSC_TSGO_BINARY: path.join(root, "stale"),
                TTSC_WATCH_WRITE_IF_CHANGED: "stale",
              },
              plugins: false,
              ...(selected.report === false
                ? {}
                : { reportProgramFiles: true }),
            },
            execution,
            selected.label ?? "ttsc.build",
            BuildTiming.createBuildTiming({}),
            "host time",
          ),
      );
    } catch (error) {
      settle();
      throw error;
    }
    return { command: settle(), result };
  };

  // 1. The whole request.
  const { command, result } = run(() => ({
    files: [source],
    stderr: "a warning\n",
    stdout: "an output\n",
  }));
  assert.equal(command.binary, host);
  assert.deepEqual(command.args, ["build", "--cwd", root]);
  assert.equal(command.cwd, root);
  assert.equal(command.env.CALLER, "kept");
  assert.equal(command.env.TTSC_BATCH, "1");
  assert.equal(command.env.TTSC_TSGO_BINARY, compiler);
  assert.equal(command.env.TTSC_NODE_BINARY, node);
  assert.deepEqual(selections, [root], "one selection for one command");
  assert.equal(command.env.TTSC_WATCH_WRITE_IF_CHANGED, undefined);
  assert.equal(command.env.TTSC_PROGRAM_FILES_CONFIG, execution.tsconfig);
  assert.match(
    command.env.TTSC_DIAGNOSTICS_COMPLETION_TOKEN!,
    /^ttsc:diagnostics-complete:[0-9a-f-]{36}$/,
  );
  const report = path.relative(root, command.env.TTSC_PROGRAM_FILES!);
  assert.ok(report.startsWith("..") || path.isAbsolute(report), report);
  assert.equal(result.status, 0);
  assert.equal(result.processCompletedNormally, true);
  assert.equal(result.stdout, "an output\n");
  assert.equal(result.stderr, "a warning\n");
  assert.deepEqual(result.programFiles, [source]);

  // Only a build or a check of the project has a Program to report.
  const ledger = new TestFailureLedger();
  for (const [label, args, expected] of [
    ["ttsc.check", ["check"], { report: true, token: true }],
    ["ttsc.check", ["fix"], { report: true, token: true }],
    ["ttsc.check", ["version"], { report: true, token: false }],
    ["ttsc.format", ["format"], { report: false, token: false }],
  ] as const)
    ledger.row(`${label} ${args[0]}`, () => {
      const asked = run(() => ({}), { args, label }).command.env;
      assert.deepEqual(
        {
          config: asked.TTSC_PROGRAM_FILES_CONFIG !== undefined,
          report: asked.TTSC_PROGRAM_FILES !== undefined,
          token: asked.TTSC_DIAGNOSTICS_COMPLETION_TOKEN !== undefined,
        },
        { config: expected.report, ...expected },
      );
    });
  const unasked = run(() => ({}), { report: false });
  assert.equal(unasked.command.env.TTSC_PROGRAM_FILES, undefined);
  assert.equal(unasked.command.env.TTSC_PROGRAM_FILES_CONFIG, undefined);
  assert.equal(unasked.result.programFiles, undefined);

  // 2. What the host wrote.
  for (const [name, files, expected] of [
    ["several files", [source, compiler], [source, compiler]],
    ["CRLF lines", [`${source}\r`], [source]],
    [
      "a bundled library is the compiler's own",
      ["bundled:///libs/lib.es5.d.ts", source],
      [library, source],
    ],
    [
      "a bundled library the compiler lacks withdraws the report",
      ["bundled:///libs/lib.dom.d.ts", source],
      undefined,
    ],
    ["an empty report", [], undefined],
    ["no report", undefined, undefined],
  ] as const)
    ledger.row(name, () => {
      const { result } = run(() => (files === undefined ? {} : { files }));
      assert.equal(result.status, 0);
      assert.deepEqual(result.programFiles, expected);
    });

  // A resident host's list that did not change is translated once, until the
  // compiler beside its libraries is another one (samchon/ttsc#2801).
  const listed = ["bundled:///libs/lib.es5.d.ts", source];
  const translated = CompilerProgramFiles.fromHost(listed, compiler);
  assert.deepEqual(translated, [library, source]);
  assert.equal(CompilerProgramFiles.fromHost(listed, compiler), translated);
  const other = path.join(root, "other", "tsc");
  fs.mkdirSync(path.dirname(other));
  assert.equal(CompilerProgramFiles.fromHost(listed, other), undefined);
  fs.rmSync(library);
  // A coarse clock could give the directory the time it already had.
  fs.utimesSync(path.dirname(library), 1, 1);
  assert.equal(CompilerProgramFiles.fromHost(listed, compiler), undefined);

  // 3. How the host ended.
  const failed = run(() => ({
    files: [source],
    status: 3,
    stdout: "src/main.ts(2,3): error TS2322: Wrong.\n",
  })).result;
  assert.equal(failed.status, 3);
  assert.equal(failed.processCompletedNormally, true);
  assert.equal(failed.stdout, "");
  assert.equal(failed.stderr, "src/main.ts(2,3): error TS2322: Wrong.\n");
  assert.deepEqual(
    failed.diagnostics.map(({ code }) => code),
    [2322],
  );
  assert.deepEqual(failed.programFiles, [source]);

  const killed = run(() => ({
    files: [source],
    signal: "SIGKILL",
    stderr: "partial",
  })).result;
  assert.equal(killed.status, 1);
  assert.equal(killed.processCompletedNormally, false);
  assert.equal(killed.stderr, "partial");
  assert.equal(killed.programFiles, undefined);

  assert.throws(
    () =>
      run(() => ({
        error: Object.assign(new Error("spawnSync host EACCES"), {
          code: "EACCES",
        }),
      })),
    {
      message: `ttsc.build: failed to spawn ${host}: spawnSync host EACCES`,
    },
  );

  // The driver's receipt names its process, its arguments and the compiler
  // channel, all in the order it reads them.
  const receipt = (command: answerCommands.ICommand): string =>
    createHash("sha256")
      .update(
        [
          ...command.args,
          ...[
            "TTSC_TSGO_ARGS",
            "TTSC_TSGO_ARGS_CWD",
            "TTSC_SEMANTIC_CONFIG_PATH",
            "TTSC_PLUGIN_CONFIG_DIR",
            "TTSC_COMPILATION_SNAPSHOT",
            "TTSC_LINKED_PLUGINS_JSON",
          ].map((name) => command.env[name] ?? ""),
        ]
          .map((value) => `${value}\0`)
          .join(""),
      )
      .digest("hex");
  for (const [name, payload, reported] of [
    [
      "its own",
      (command) => JSON.stringify({ command: receipt(command), pid: 1 }),
      true,
    ],
    [
      "another process",
      (command) => JSON.stringify({ command: receipt(command), pid: 2 }),
      undefined,
    ],
    [
      "another command",
      () => JSON.stringify({ command: "0".repeat(64), pid: 1 }),
      undefined,
    ],
    ["broken", () => "{", undefined],
  ] satisfies [
    string,
    (command: answerCommands.ICommand) => string,
    true | undefined,
  ][])
    ledger.row(`a receipt of ${name}`, () => {
      const { result } = run((command) => ({
        status: 2,
        stderr: `before\n${command.env.TTSC_DIAGNOSTICS_COMPLETION_TOKEN} ${payload(command)}\nafter\n`,
      }));
      assert.equal(result.typeScriptDiagnosticsReported, reported);
      assert.equal(result.stderr, "beforeafter\n");
    });

  // 4. No system directory qualifies.
  const inside = withoutSystemTemp(() => run(() => ({ files: [source] })));
  assert.equal(
    path.dirname(path.dirname(inside.command.env.TTSC_PROGRAM_FILES!)),
    path.join(root, "node_modules", ".cache", "ttsc", "temp"),
  );
  assert.deepEqual(inside.result.programFiles, [source]);
  ledger.throwIfFailed("Host commands were asked or read wrongly");
}
