import assert from "node:assert/strict";
import path from "node:path";

import { TtscBenchmarkGraphToolCommand } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphToolCommand.ts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the command lines of the compared tools (#3853).
 *
 * The runner builds an index, the index benchmark times the same build, and the
 * agents ask the tool. All three must start the program that the operator chose.
 *
 * 1. Name each program by nothing, by a variable, and by an option beside it.
 * 2. Name a program by a relative path.
 * 3. Make each command line for Windows too.
 *
 * @evidence contracts/testing.md#behavioral-verification Every program of the graph benchmark takes these command lines from these functions.
 * @evidence contracts/testing.md#independent-expectations The benchmark's manual documents the options, the variables, their order and the default programs.
 * @evidence contracts/testing.md#distinguishing-cases An option and a variable name different programs at once, so a reader of one alone fails. A name without a slash must stay for PATH.
 * @evidence contracts/testing.md#execution-ownership The case passes its own variables and platform, and starts nothing.
 */
export function test_benchmark_tool_commands_follow_the_operator(): void {
  const failures = new TestFailureLedger();
  const command = TtscBenchmarkGraphToolCommand;
  const git = "git+https://github.com/oraios/serena";
  const environment = {
    CODEBASE_MEMORY_MCP_BINARY: "variable-cbm",
    SERENA_MCP_COMMAND: "variable-uvx",
    SERENA_SOURCE: "variable-serena",
  };
  for (const [name, env, options, memory, serena] of [
    ["nothing", {}, {}, "codebase-memory-mcp", ["uvx", git]],
    [
      "variables",
      environment,
      {},
      "variable-cbm",
      ["variable-uvx", "variable-serena"],
    ],
    [
      "options",
      environment,
      {
        "cbm-binary": "option-cbm",
        "serena-command": "option-uvx",
        "serena-source": "option-serena",
      },
      "option-cbm",
      ["option-uvx", "option-serena"],
    ],
    [
      "the long option",
      {},
      { "cbm-binary": "short", "codebase-memory-binary": "long" },
      "long",
      ["uvx", git],
    ],
  ] as const)
    for (const [platform, shell] of [
      ["linux", []],
      ["win32", ["cmd.exe", "/d", "/s", "/c"]],
    ] as const)
      failures.row(`${name} on ${platform}`, () => {
        const host = { env, platform };
        assert.deepEqual(
          [
            command.codegraph(["init", "/a b"], host),
            command.codebaseMemory(options, ["cli"], host),
            command.serena(options, ["project", "index"], host),
          ].map(([program, args]) => [program, ...args]),
          [
            [...shell, "codegraph", "init", "/a b"],
            [...shell, memory, "cli"],
            [
              ...shell,
              serena[0],
              "--from",
              serena[1],
              "serena",
              "project",
              "index",
            ],
          ],
        );
      });
  failures.row("a program in a folder", () =>
    assert.equal(
      command.codebaseMemoryBinary({ "cbm-binary": "./bin/cbm" }),
      path.resolve("bin", "cbm"),
    ),
  );
  failures.throwIfFailed("a tool is started in another way");
}
