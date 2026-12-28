import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { BuildTiming } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies that a failed host counts as having reported every TypeScript
 * diagnostic only by the receipt of its own command. Any other line would let
 * the launcher skip the check that finds the rest.
 *
 * 1. Let the host fail and print a receipt with its own command and process.
 * 2. Print one of another process, of another command, and a broken one.
 * 3. In every row the receipt is gone from the text that the user sees.
 *
 * @evidence contracts/testing.md#behavioral-verification The production command runner reads the text of an answered command.
 * @evidence contracts/testing.md#independent-expectations The key is hashed here from the arguments and variables that the driver hashes, in the order it reads them.
 * @evidence contracts/testing.md#distinguishing-cases Each refused receipt differs from the accepted one in a single part.
 * @evidence contracts/testing.md#execution-ownership One temporary project; the command is answered in process and starts nothing.
 */
export function test_only_the_receipt_of_its_own_command_ends_a_check(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      host: "",
      "package.json": "{}",
      "tsconfig.json": "{}",
      tsc: "",
    }),
  );
  const execution = {
    ...BuildExecution.resolveExecutionContext({
      binary: path.join(root, "tsc"),
      cwd: root,
      plugins: false,
    }),
    // The real selection would hash the whole Node executable for each command.
    edges: { node: () => path.join(root, "node") },
  };
  const plugin: ITtscLoadedNativePlugin = {
    binary: path.join(root, "host"),
    config: { transform: "@unit/host" },
    kind: "executable",
    name: "host",
    source: root,
    stage: "transform",
  };
  const own = (command: answerCommands.ICommand): string =>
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
  const rows: [
    string,
    (command: answerCommands.ICommand) => string,
    true | undefined,
  ][] = [
    [
      "its own",
      (command) => JSON.stringify({ command: own(command), pid: 1 }),
      true,
    ],
    [
      "another process",
      (command) => JSON.stringify({ command: own(command), pid: 2 }),
      undefined,
    ],
    [
      "another command",
      () => JSON.stringify({ command: "0".repeat(64), pid: 1 }),
      undefined,
    ],
    ["a broken text", () => "{", undefined],
  ];
  const ledger = new TestFailureLedger();
  for (const [name, payload, reported] of rows)
    ledger.row(`a receipt of ${name}`, () => {
      const result = answerCommands(
        (command) => ({
          status: 2,
          stderr: `before\n${command.env.TTSC_DIAGNOSTICS_COMPLETION_TOKEN} ${payload(command)}\nafter\n`,
        }),
        () =>
          BuildExecution.runNativePluginCommand(
            plugin,
            ["build", "--cwd", root],
            { cwd: root, env: {}, plugins: false },
            execution,
            "ttsc.build",
            BuildTiming.createBuildTiming({}),
            "host time",
          ),
      );
      assert.equal(result.typeScriptDiagnosticsReported, reported);
      assert.equal(result.stderr, "beforeafter\n");
    });
  ledger.throwIfFailed("A receipt was judged wrongly");
}
