import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a watch type check asks the compiler for the Program's files only
 * where it prints them as a list, and reads each answer for what it is.
 *
 * The compiler prints the `--explainFiles` explanation in place of the
 * `--listFiles` list. The watch read that explanation as a list: only its
 * absolute lines became members, and those lines left the displayed output.
 *
 * 1. Check projects that explain, list, build incrementally or do none of it:
 *    require the exact command, the membership and the displayed text.
 * 2. Answer an ordinary check with diagnostics, with an empty list, with a signal
 *    and with a failed start: a diagnostic stays displayed and is no member,
 *    and a killed compiler reports no membership.
 * 3. List for a workspace emit under the same option: the plain list is asked for,
 *    and a list that may be a part is an error, with a status or without
 *    (#2461, #2468).
 * 4. Check again and again behind a response file: the compiler shows its options
 *    once for each selection and argument list, and again after it failed to.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual BuildExecution.runWatchTypeCheck; the launch owner answers the compiler's command and records it.
 * @evidence contracts/testing.md#independent-expectations Each config option, printed text, argument list and membership is a literal of its row.
 * @evidence contracts/testing.md#distinguishing-cases Explained, listed and plain projects separate a list from an explanation; a diagnostic with an absolute name separates a member from a report, and a signal separates a partial list from a complete one.
 * @evidence contracts/testing.md#execution-ownership One source unit in one temporary project; the compiler is an empty file and nothing starts.
 */
export function test_watch_type_check_reports_no_program_under_explain_files(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-watch-explain-files-"),
  );
  const source = path.join(root, "src", "main.ts");
  fs.mkdirSync(path.dirname(source));
  fs.writeFileSync(source, "export const main = 1;\n");
  const compiler = path.join(root, "tsc");
  fs.writeFileSync(compiler, "");
  const tsconfig = path.join(root, "tsconfig.json");
  const state = path.join(root, "state.tsbuildinfo");
  const check = (
    compilerOptions: object,
    reply: answerCommands.IReply,
    buildInfoFile?: string,
  ) => {
    fs.writeFileSync(
      tsconfig,
      JSON.stringify({ compilerOptions, include: ["src"] }),
    );
    const options = {
      binary: compiler,
      cwd: root,
      env: { CALLER: "kept" },
      plugins: false as const,
      structuredDiagnostics: true,
    };
    const execution = BuildExecution.resolveExecutionContext(options);
    const commands: answerCommands.ICommand[] = [];
    const result = answerCommands(
      (command) => {
        commands.push(command);
        return reply;
      },
      () => BuildExecution.runWatchTypeCheck(execution, options, buildInfoFile),
    );
    assert.equal(commands.length, 1, "one compiler run answers the cycle");
    assert.equal(commands[0]!.binary, compiler);
    assert.equal(commands[0]!.cwd, root);
    assert.equal(commands[0]!.env.CALLER, "kept");
    return { args: commands[0]!.args, result };
  };
  const base = ["-p", tsconfig, "--pretty", "false", "--noEmit"];
  const list = ["--listFiles", "true"];
  const incremental = ["--incremental", "true", "--tsBuildInfoFile", state];

  // 1. What is asked for, and what the answer becomes.
  const ledger = new TestFailureLedger();
  const explanation = `${source}\n  Matched by include pattern 'src'\n`;
  for (const [name, compilerOptions, stdout, args, files, displayed] of [
    ["plain", {}, `${source}\n`, [...base, ...list], [source], ""],
    [
      "listed by the user",
      { listFiles: true },
      `${source}\n`,
      [...base, ...list],
      [source],
      `${source}\n`,
    ],
    [
      "explained",
      { explainFiles: true },
      explanation,
      base,
      undefined,
      explanation,
    ],
    [
      "explained and listed",
      { explainFiles: true, listFiles: true },
      explanation,
      base,
      undefined,
      explanation,
    ],
  ] as const)
    ledger.row(name, () => {
      const plain = check(compilerOptions, { stdout });
      assert.deepEqual(plain.args, args);
      assert.equal(plain.result.status, 0);
      assert.deepEqual(plain.result.programFiles, files);
      assert.equal(plain.result.stdout, displayed);
      const kept = check(compilerOptions, { stdout }, state);
      assert.deepEqual(kept.args, [...args, ...incremental]);
    });
  ledger.throwIfFailed("a check asked for or read the wrong list");
  // The user's own incremental state is not replaced.
  assert.deepEqual(check({ incremental: true }, {}, state).args, [
    ...base,
    ...list,
  ]);

  // 2. Every other end.
  const error = `${source}(1,14): error TS2322: Wrong.\n`;
  const count = "Files:   1\n";
  const wrong = check(
    {},
    { status: 2, stdout: `${error}${source}\r\n${count}` },
  );
  assert.equal(wrong.result.status, 2);
  assert.deepEqual(wrong.result.programFiles, [source]);
  assert.equal(wrong.result.stdout + wrong.result.stderr, error + count);
  assert.deepEqual(
    wrong.result.diagnostics.map(({ code, file }) => [code, file]),
    [[2322, source]],
  );
  assert.equal(check({}, {}).result.programFiles, undefined);
  const killed = check({}, { signal: "SIGKILL", stdout: `${source}\n` });
  assert.equal(killed.result.status, 1);
  assert.equal(killed.result.programFiles, undefined);
  assert.throws(() => check({}, { error: new Error("spawnSync tsc ENOENT") }), {
    message: `ttsc: failed to spawn ${compiler}: spawnSync tsc ENOENT`,
  });

  // 3. The listing of an emit that shares the sources out by project.
  const share = (reply: answerCommands.IReply): readonly string[] => {
    const options = {
      binary: compiler,
      cwd: root,
      passthrough: ["--explainFiles", "true"],
      plugins: false as const,
    };
    const execution = BuildExecution.resolveExecutionContext(options);
    return answerCommands(
      ({ args }) => {
        assert.deepEqual(args, [
          "-p",
          tsconfig,
          "--explainFiles",
          "true",
          "--listFilesOnly",
          "true",
          "--explainFiles",
          "false",
          "--diagnostics",
          "true",
        ]);
        return reply;
      },
      () => BuildExecution.listProgramFiles(execution, options),
    );
  };
  const listed = `${source}\n`;
  assert.deepEqual(share({ stdout: listed }), [source]);
  assert.deepEqual(share({ status: 2, stdout: error + listed + count }), [
    source,
  ]);
  assert.deepEqual(
    share({ status: 1, stdout: "error TS18003: No inputs were found.\n" }),
    [],
    "the build reports why there is none",
  );
  for (const cut of [
    { status: 1, stdout: listed },
    { status: 1, stdout: error + listed },
    { status: 1, stdout: "" },
    { signal: "SIGKILL", stdout: listed },
  ] as const)
    ledger.row(`a list cut by ${JSON.stringify(cut)}`, () =>
      assert.throws(() => share(cut), /before its list of files was whole/),
    );
  ledger.throwIfFailed("a part of a list passed as the whole");

  // 4. The options behind a response file, which only the compiler can show.
  const response = path.join(root, "options.txt");
  fs.writeFileSync(response, "--explainFiles\n");
  const responding = {
    binary: compiler,
    cwd: root,
    passthrough: ["@options.txt"],
    plugins: false as const,
  };
  let shows = false;
  const runs = (
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
    passthrough = responding.passthrough,
  ): string[] => {
    const asked: string[] = [];
    answerCommands(
      ({ args }) => {
        const shown = args.includes("--showConfig");
        asked.push(shown ? "show" : args.includes("--listFiles") ? "list" : "");
        return shown && shows
          ? { stdout: '{"compilerOptions":{"explainFiles":true}}' }
          : { status: shown ? 1 : 0 };
      },
      () =>
        BuildExecution.runWatchTypeCheck(
          execution,
          { ...responding, passthrough },
          undefined,
        ),
    );
    return asked;
  };
  const selection = BuildExecution.resolveExecutionContext(responding);
  assert.deepEqual(runs(selection), ["show", "list"], "nothing is known");
  shows = true;
  assert.deepEqual(runs(selection), ["show", ""]);
  assert.deepEqual(runs(selection), [""], "one selection asks once");
  assert.deepEqual(runs(selection, ["@options.txt", "--strict"]), ["show", ""]);
  const next = BuildExecution.resolveExecutionContext(responding);
  assert.deepEqual(runs(next), ["show", ""], "a new selection asks anew");
}
