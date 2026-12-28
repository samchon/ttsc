import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { TtscBenchmarkGraphStep } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphStep.ts";
import { TtscBenchmarkGraphToolIndex } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphToolIndex.ts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the index of each compared tool starts from nothing (#3918).
 *
 * The time of a build is published beside the tool. One that starts from an old
 * index is no cold build.
 *
 * 1. Leave an old index in a checkout and in the cache of the run.
 * 2. Build the index of each tool, and look at the folders when the build starts.
 * 3. Build with an index mode, and remove everything again.
 *
 * @evidence contracts/testing.md#behavioral-verification The index benchmark builds, times and removes each index through these functions.
 * @evidence contracts/testing.md#independent-expectations The commands are those that the manual of each tool names. Only the index build counts as setup time.
 * @evidence contracts/testing.md#distinguishing-cases Serena needs two commands and the time of the second alone. `codebase-memory` keeps its index outside the checkout, so a removal inside alone leaves it.
 * @evidence contracts/testing.md#execution-ownership The case records the commands and starts none. Each tool owns a checkout and a run folder.
 */
export function test_benchmark_tool_indexes_are_built_anew(): void {
  const failures = new TestFailureLedger();
  const git = "git+https://github.com/oraios/serena";
  for (const [tool, folder, commands] of [
    [
      "codegraph",
      ".codegraph",
      (directory: string) => [["codegraph", "init", directory]],
    ],
    [
      "codebase-memory",
      ".codebase-memory",
      (directory: string) => [
        [
          "codebase-memory-mcp",
          "cli",
          "index_repository",
          JSON.stringify({ repo_path: directory, mode: "fast" }),
        ],
      ],
    ],
    [
      "serena",
      ".serena",
      (directory: string) => [
        [
          "uvx",
          "--from",
          git,
          "serena",
          "project",
          "create",
          directory,
        ],
        ["uvx", "--from", git, "serena", "project", "index"],
      ],
    ],
  ] as const)
    failures.row(tool, () => {
      const root = TestProject.tmpdir("graph-index-");
      const directory = path.join(root, "checkout");
      const outDirectory = path.join(root, "out");
      const cache = path.join(outDirectory, "codebase-memory-cache", "vue");
      const exclude = path.join(directory, ".git", "info", "exclude");
      for (const old of [path.join(directory, folder), cache]) {
        fs.mkdirSync(old, { recursive: true });
        fs.writeFileSync(path.join(old, "old"), "");
      }
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.writeFileSync(exclude, "");

      const started: string[][] = [];
      const options: TtscBenchmarkGraphStep.IOptions[] = [];
      const start = (
        command: string,
        args: readonly string[],
        given: TtscBenchmarkGraphStep.IOptions,
      ) => {
        started.push([command, ...args]);
        options.push(given);
        assert.equal(fs.existsSync(path.join(directory, folder)), false);
        assert.deepEqual(
          fs.readdirSync(cache),
          tool === "codebase-memory" ? [] : ["old"],
        );
      };
      const request: TtscBenchmarkGraphToolIndex.IRequest = {
        tool,
        project: "vue",
        directory,
        outDirectory,
        options: {},
        host: { env: { TTSC_BENCH_CBM_MODE: "fast" }, platform: "linux" },
        step: {
          say: () => {},
          run: start,
          time: (...step) => {
            start(...step);
            return started.length * 10;
          },
        },
      };
      const expected = commands(directory);
      assert.equal(
        TtscBenchmarkGraphToolIndex.build(request),
        expected.length * 10,
      );
      assert.deepEqual(started, expected);
      assert.match(
        fs.readFileSync(exclude, "utf8"),
        new RegExp(`^\\${folder}/$`, "m"),
      );
      const last = options.at(-1)!;
      assert.equal(last.logBase, path.join(outDirectory, `${tool}-index-vue`));
      assert.deepEqual(
        last.env,
        tool === "codebase-memory"
          ? { CBM_CACHE_DIR: cache, CBM_LOG_LEVEL: "warn" }
          : undefined,
      );
      if (tool === "serena")
        for (const { cwd, input } of options) {
          assert.equal(cwd, directory);
          assert.match(input ?? "", /^(?:n\n){22,}$/);
        }

      fs.mkdirSync(path.join(directory, folder));
      TtscBenchmarkGraphToolIndex.remove(request);
      assert.deepEqual(fs.readdirSync(directory), [".git"]);
      assert.equal(fs.existsSync(cache), tool !== "codebase-memory");
    });
  failures.throwIfFailed("an index is not built from nothing");
}
