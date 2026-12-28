import assert from "node:assert/strict";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies that a watch asks the compiler for the options behind a response file
 * once per selection and argument list. Only the compiler can read them, and
 * each question is a process in every cycle.
 *
 * 1. Fail to show the options. The check lists as if nothing were known, and the
 *    next one asks again.
 * 2. Show them. The check behind it asks no more and follows what they say.
 * 3. Change the arguments, and select the project anew. Each asks once.
 *
 * @evidence contracts/testing.md#behavioral-verification The production watch check runs over one selection, and the launch owner records every command that it asks for.
 * @evidence contracts/testing.md#independent-expectations Each sequence of commands is a literal.
 * @evidence contracts/testing.md#distinguishing-cases A failed answer is not kept and a good one is. Another argument list and another selection share the files and ask again.
 * @evidence contracts/testing.md#execution-ownership One temporary project; the compiler is an empty file and nothing starts.
 */
export function test_options_behind_a_response_file_are_shown_once_per_selection(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "options.txt": "--explainFiles\n",
      "src/main.ts": "export const main = 1;\n",
      "tsconfig.json": '{"include":["src"]}',
      tsc: "",
    }),
  );
  const options = {
    binary: path.join(root, "tsc"),
    cwd: root,
    passthrough: ["@options.txt"],
    plugins: false as const,
  };
  let shows = false;
  const asked = (
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
    passthrough = options.passthrough,
  ): string[] => {
    const commands: string[] = [];
    answerCommands(
      ({ args }) => {
        const shown = args.includes("--showConfig");
        commands.push(
          shown ? "show" : args.includes("--listFiles") ? "list" : "check",
        );
        return shown && shows
          ? { stdout: '{"compilerOptions":{"explainFiles":true}}' }
          : { status: shown ? 1 : 0 };
      },
      () =>
        BuildExecution.runWatchTypeCheck(
          execution,
          { ...options, passthrough },
          undefined,
        ),
    );
    return commands;
  };
  const selection = BuildExecution.resolveExecutionContext(options);

  // 1. Nothing is known.
  assert.deepEqual(asked(selection), ["show", "list"]);

  // 2. An explanation takes the place of a list, so none is asked for.
  shows = true;
  assert.deepEqual(asked(selection), ["show", "check"]);
  assert.deepEqual(asked(selection), ["check"], "one selection asks once");

  // 3. Other arguments and another selection.
  assert.deepEqual(asked(selection, ["@options.txt", "--strict"]), [
    "show",
    "check",
  ]);
  const next = BuildExecution.resolveExecutionContext(options);
  assert.deepEqual(asked(next), ["show", "check"], "a new selection asks anew");
}
