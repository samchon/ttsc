import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkConstant } from "../../../../../benchmarks/graph/src/TtscBenchmarkConstant.ts";
import { TtscBenchmarkGraphBinary } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphBinary.ts";
import { TtscBenchmarkGraphToolServer } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphToolServer.ts";

/**
 * Verifies every agent of the graph benchmark gets the same server for a tool
 * (#3934).
 *
 * 1. Make the server of each comparator, with and without the options of the
 *    operator.
 * 2. Make the server of `@ttsc/graph` from a launcher that exists and from one
 *    that was never built.
 * 3. Build its native program, for each kind of system, with and without a Go
 *    below the home of the operator.
 *
 * @evidence contracts/testing.md#behavioral-verification The harness of both agents and the index benchmark take the server and the program from these functions.
 * @evidence contracts/testing.md#independent-expectations The commands are written out from the manuals of the tools. The launcher reads the path of its program from TTSC_GRAPH_BINARY.
 * @evidence contracts/testing.md#distinguishing-cases Only `ttsc-graph` may ask for a build. A missing launcher must stop before the compiler starts, and an absent cache directory must not become a variable.
 * @evidence contracts/testing.md#execution-ownership The case records the build and starts nothing. It owns every folder that it reads or creates.
 */
export function test_benchmark_graph_tools_are_served_by_one_rule(): void {
  const failures = new TestFailureLedger();
  const root = TestProject.tmpdir("graph-server-");
  const launcher = path.join(root, "bin.js");
  fs.writeFileSync(launcher, "");
  let builds = 0;
  const serve = (
    tool: TtscBenchmarkGraphToolServer.IProps["tool"],
    props: Partial<TtscBenchmarkGraphToolServer.IProps> = {},
  ) =>
    TtscBenchmarkGraphToolServer.of(
      {
        tool,
        harness: "claude-code",
        directory: "/work/zod",
        tsconfig: "tsconfig.graph.json",
        options: {},
        launcher,
        build: () => {
          ++builds;
          return "/run/ttscgraph";
        },
        ...props,
      },
      { env: {}, platform: "linux" },
    );

  failures.row("codegraph", () =>
    assert.deepEqual(serve("codegraph"), {
      command: "codegraph",
      args: ["serve", "--mcp", "--path", "/work/zod"],
      env: { CODEGRAPH_NO_DAEMON: "1" },
    }),
  );
  failures.row("codebase-memory", () => {
    assert.deepEqual(serve("codebase-memory"), {
      command: "codebase-memory-mcp",
      args: [],
      env: { CBM_LOG_LEVEL: "warn" },
    });
    assert.deepEqual(
      serve("codebase-memory", {
        options: { "cbm-binary": "own", "cbm-cache-dir": "/run/cache" },
      }),
      {
        command: "own",
        args: [],
        env: { CBM_CACHE_DIR: "/run/cache", CBM_LOG_LEVEL: "warn" },
      },
    );
  });
  failures.row("serena", () => {
    const { args, command, env } = serve("serena", { harness: "codex" });
    assert.deepEqual([command, env], ["uvx", undefined]);
    assert.equal(args[args.indexOf("--context") + 1], "codex");
    assert.equal(args[args.indexOf("--project") + 1], "/work/zod");
  });
  failures.row("ttsc-graph", () => {
    assert.equal(builds, 0, "a comparator built the native program");
    assert.deepEqual(serve("ttsc-graph"), {
      command: process.execPath,
      args: [
        launcher,
        "--cwd",
        "/work/zod",
        "--tsconfig",
        "tsconfig.graph.json",
      ],
      env: { TTSC_GRAPH_BINARY: "/run/ttscgraph" },
    });
    assert.equal(builds, 1);
  });
  failures.row("a launcher that was never built", () => {
    const missing = path.join(root, "missing.js");
    assert.throws(() => serve("ttsc-graph", { launcher: missing }), {
      message: `@ttsc/graph launcher not built: ${missing}\nRun \`pnpm -C packages/graph build\` (or a full workspace build) first.`,
    });
    assert.equal(builds, 1);
  });

  const home = path.join(root, "home");
  const go = path.join(home, "go-sdk", "go", "bin");
  fs.mkdirSync(go, { recursive: true });
  for (const [platform, operator, name, PATH] of [
    ["linux", path.join(root, "nobody"), "ttscgraph", undefined],
    ["win32", home, "ttscgraph.exe", `${go}${path.delimiter}/usr/bin`],
  ] as const)
    failures.row(`the program on ${platform}`, () => {
      const directory = path.join(root, platform);
      const steps: unknown[] = [];
      const program = TtscBenchmarkGraphBinary.build(
        {
          directory,
          logDirectory: root,
          step: {
            run: (command, args, options) => {
              // Go refuses a temporary directory that does not exist.
              assert.deepEqual(fs.readdirSync(directory).sort(), [
                "go-cache",
                "go-tmp",
              ]);
              steps.push([command, args, options]);
            },
          },
        },
        { env: { PATH: "/usr/bin" }, home: operator, platform },
      );
      assert.equal(program, path.join(directory, name));
      assert.deepEqual(steps, [
        [
          "go",
          ["build", "-o", program, "./cmd/ttscgraph"],
          {
            label: "go build ttscgraph",
            logBase: path.join(root, "go-build-ttscgraph"),
            cwd: path.join(
              TtscBenchmarkConstant.REPOSITORY_ROOT,
              "packages",
              "ttsc",
            ),
            env: {
              GOCACHE: path.join(directory, "go-cache"),
              GOTMPDIR: path.join(directory, "go-tmp"),
              ...(PATH === undefined ? {} : { PATH }),
            },
          },
        ],
      ]);
    });
  failures.throwIfFailed("a tool is served in another way");
}
