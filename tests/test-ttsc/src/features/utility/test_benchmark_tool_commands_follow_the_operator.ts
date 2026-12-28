import assert from "node:assert/strict";
import path from "node:path";

import { TtscBenchmarkGraphToolCommand } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphToolCommand.ts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the command lines of the compared tools (#3918).
 *
 * The runner builds an index, the index benchmark times the same build, and the
 * agents ask the tool. All three must start the program that the operator chose.
 *
 * 1. Name each program by nothing, by a variable, and by an option beside it.
 * 2. Make the command lines of the build and of the server, for Windows too.
 * 3. Name each program by a relative path, and one in a folder with a space
 *    (#4029).
 * 4. Write the whole argument list of the Serena server.
 *
 * @evidence contracts/testing.md#behavioral-verification Every program of the graph benchmark takes these command lines from these functions.
 * @evidence contracts/testing.md#independent-expectations The benchmark's manual documents the options, the variables, their order and the default programs.
 * @evidence contracts/testing.md#distinguishing-cases An option and a variable name different programs at once, so a reader of one alone fails. The build and the server of Serena start from one source. A name without a slash must stay for PATH. An agent quotes the arguments of a server itself, so those of `codegraph` stay apart.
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
    for (const platform of ["linux", "win32"] as const)
      failures.row(`${name} on ${platform}`, () => {
        const host = { env, platform };
        const start = (program: string, args: string[]) =>
          platform === "linux"
            ? { command: program, args }
            : {
                command: "cmd.exe",
                args: [
                  "/d",
                  "/v:off",
                  "/s",
                  "/c",
                  `"${[program, ...args.map((arg) => `^"${arg.replace(" ", "^ ")}^"`)].join(" ")}"`,
                ],
                windowsVerbatimArguments: true,
              };
        assert.deepEqual(
          [
            command.codegraph(["init", "/a b"], host),
            command.codebaseMemory(options, ["cli"], host),
            command.serena(options, ["project", "index"], host),
          ],
          [
            start("codegraph", ["init", "/a b"]),
            start(memory, ["cli"]),
            start(serena[0], [
              "--from",
              serena[1],
              "serena",
              "project",
              "index",
            ]),
          ],
        );
        const server = ["codegraph", "serve", "--mcp", "--path", "/a b"];
        assert.deepEqual(
          [
            command.codegraphServer("/a b", host),
            command.serenaServer(options, "codex", "/a b", host),
          ].map(([program, args]) => [program, ...args]),
          [
            platform === "linux"
              ? server
              : ["cmd.exe", "/d", "/v:off", "/s", "/c", ...server],
            [
              serena[0],
              "--from",
              serena[1],
              "serena",
              "start-mcp-server",
              "--context",
              "codex",
              "--project",
              "/a b",
              "--enable-web-dashboard",
              "False",
              "--open-web-dashboard",
              "False",
              "--log-level",
              "WARNING",
            ],
          ],
        );
      });
  failures.row("a program in a folder with a space on win32", () =>
    assert.deepEqual(
      command.of("C:\\Program Files\\uvx.cmd", ["--version"], {
        env: {},
        platform: "win32",
      }),
      {
        command: "cmd.exe",
        args: [
          "/d",
          "/v:off",
          "/s",
          "/c",
          '"C:\\Program^ Files\\uvx.cmd ^"--version^""',
        ],
        windowsVerbatimArguments: true,
      },
    ),
  );
  failures.row("a program in a folder", () => {
    const host = { env: {}, platform: "linux" } as const;
    const options = {
      "cbm-binary": "./bin/cbm",
      "serena-command": "./bin/uvx",
    };
    assert.deepEqual(
      [
        command.codebaseMemory(options, [], host).command,
        command.serena(options, [], host).command,
        command.serenaServer(options, "codex", "/a b", host)[0],
      ],
      [
        path.resolve("bin", "cbm"),
        path.resolve("bin", "uvx"),
        path.resolve("bin", "uvx"),
      ],
    );
  });
  failures.row("a server with arguments of the operator", () => {
    const server = (options: Record<string, string>) =>
      command.serenaServer(options, "codex", "/a b", {
        env: { ...environment, SERENA_MCP_ARGS: "variable {repo}" },
        platform: "linux",
      });
    assert.deepEqual(server({}), ["variable-uvx", ["variable", "/a b"]]);
    assert.deepEqual(server({ "serena-args": '["option", "{cwd}"]' }), [
      "variable-uvx",
      ["option", "/a b"],
    ]);
  });
  failures.throwIfFailed("a tool is started in another way");
}
