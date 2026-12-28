import assert from "node:assert/strict";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies that an emit which shares its sources out by project takes only a
 * whole list from the compiler, because a source that a cut list lacks would be
 * written by no project (samchon/ttsc#2461, samchon/ttsc#2468).
 *
 * 1. List under `--explainFiles`, whose explanation would stand where the list
 *    does. The plain list is asked for behind the user's option.
 * 2. Read a list beside a diagnostic, and none where the config names no input.
 * 3. Cut the list with a status, with a diagnostic, with no text and with a
 *    signal. Each is an error.
 *
 * @evidence contracts/testing.md#behavioral-verification The production listing asks one command of the launch owner and reads its answer.
 * @evidence contracts/testing.md#independent-expectations The argument list, each printed text and each list are literals. The compiler prints its counts behind a list that is whole.
 * @evidence contracts/testing.md#distinguishing-cases The failed list with the counts is taken and the same list without them is not. No input and no text differ by the diagnostic alone.
 * @evidence contracts/testing.md#execution-ownership One temporary project; the compiler is an empty file and nothing starts.
 */
export function test_a_shared_emit_lists_its_program_whole_or_fails(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/main.ts": "export const main = 1;\n",
      "tsconfig.json": '{"include":["src"]}',
      tsc: "",
    }),
  );
  const source = path.join(root, "src", "main.ts");
  const options = {
    binary: path.join(root, "tsc"),
    cwd: root,
    passthrough: ["--explainFiles", "true"],
    plugins: false as const,
  };
  const execution = BuildExecution.resolveExecutionContext(options);
  const share = (reply: answerCommands.IReply): readonly string[] =>
    answerCommands(
      ({ args }) => {
        // 1. The last spelling of an option wins.
        assert.deepEqual(args, [
          "-p",
          path.join(root, "tsconfig.json"),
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
  const listed = `${source}\n`;
  const error = `${source}(1,14): error TS2322: Wrong.\n`;
  const count = "Files:   1\n";
  const ledger = new TestFailureLedger();

  // 2. A whole list.
  ledger.row("a list alone", () =>
    assert.deepEqual(share({ stdout: listed }), [source]),
  );
  ledger.row("a list between a diagnostic and the counts", () =>
    assert.deepEqual(share({ status: 2, stdout: error + listed + count }), [
      source,
    ]),
  );
  ledger.row("no input, which the build reports", () =>
    assert.deepEqual(
      share({ status: 1, stdout: "error TS18003: No inputs were found.\n" }),
      [],
    ),
  );

  // 3. A part of one.
  for (const cut of [
    { status: 1, stdout: listed },
    { status: 1, stdout: error + listed },
    { status: 1, stdout: "" },
    { signal: "SIGKILL", stdout: listed },
  ] as const)
    ledger.row(`a list cut by ${JSON.stringify(cut)}`, () =>
      assert.throws(() => share(cut), /before its list of files was whole/),
    );
  ledger.throwIfFailed("A part of a list passed as the whole");
}
