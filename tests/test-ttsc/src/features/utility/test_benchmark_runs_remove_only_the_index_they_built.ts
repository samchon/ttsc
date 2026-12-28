import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphToolIndex } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphToolIndex.ts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a run finds the index that it reuses, and leaves it (#3919).
 *
 * An agent that asks a tool without its index costs as much as any other, and
 * the report does not tell the two apart.
 *
 * 1. Open the index of each tool with no option, to keep it, and to reuse it.
 * 2. Compare the builds, the reported time, and the folders after the end.
 * 3. Reuse an index that nobody built, and fail a build half way.
 * 4. Name the directories that the setup must leave alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The runner opens an index before the agents of a tool, closes it after them, and passes the spared directories to the setup.
 * @evidence contracts/testing.md#independent-expectations The manual says of each option whether it reuses, and whether it keeps. An index that a run did not build is the operator's.
 * @evidence contracts/testing.md#distinguishing-cases The operator's cache of `codebase-memory` lies outside the checkout and the run. Serena is reused by the option to keep it too, but only with a cache.
 * @evidence contracts/testing.md#execution-ownership The case records the commands and starts none. Each row owns a checkout, a run folder and a cache.
 */
export function test_benchmark_runs_remove_only_the_index_they_built(): void {
  const failures = new TestFailureLedger();
  const { open, reusable, spared } = TtscBenchmarkGraphToolIndex;
  const scene = (
    tool: TtscBenchmarkGraphToolIndex.Tool,
    folder: string,
    old: readonly string[],
    build?: () => void,
  ) => {
    const root = TestProject.tmpdir("graph-reuse-");
    const directory = path.join(root, "checkout");
    const cache = path.join(root, "operator-cache");
    const own = path.join(root, "out", "codebase-memory-cache", "vue");
    fs.mkdirSync(directory);
    for (const name of old)
      fs.mkdirSync(path.join(root, name), { recursive: true });
    const said: string[] = [];
    let builds = 0;
    const start = () => {
      ++builds;
      fs.mkdirSync(path.join(directory, folder, "cache"), { recursive: true });
      build?.();
    };
    const request: TtscBenchmarkGraphToolIndex.IRequest = {
      tool,
      project: "vue",
      directory,
      outDirectory: path.join(root, "out"),
      options: {},
      host: { env: { CBM_CACHE_DIR: cache }, platform: "linux" },
      step: {
        say: (text) => void said.push(text),
        run: () => {},
        time: () => {
          start();
          return 7;
        },
      },
    };
    return {
      cache,
      own,
      request,
      builds: () => builds,
      said,
      left: () =>
        [path.join(directory, folder), own, cache].map((file) =>
          fs.existsSync(file),
        ),
    };
  };

  for (const [tool, folder, keep, reuse] of [
    [
      "codegraph",
      ".codegraph",
      "--keep-codegraph-index",
      "--no-codegraph-index",
    ],
    [
      "codebase-memory",
      ".codebase-memory",
      "--keep-codebase-memory-index",
      "--no-codebase-memory-index",
    ],
    ["serena", ".serena", "--keep-serena-project", "--no-serena-index"],
  ] as const) {
    const memory = tool === "codebase-memory";
    const old = [path.join("checkout", folder), "operator-cache"];
    failures.row(`${tool} without an option`, () => {
      const { builds, left, own, request, said } = scene(tool, folder, old);
      const index = open(request, new Set());
      assert.deepEqual(
        [index.setupMs, index.cacheDirectory],
        [7, memory ? own : undefined],
      );
      assert.deepEqual(left(), [true, memory, true]);
      index.close();
      assert.deepEqual(left(), [false, false, true]);
      assert.deepEqual([builds(), said], [1, []]);
    });
    failures.row(`${tool} to keep`, () => {
      const { builds, left, request } = scene(tool, folder, old);
      const index = open(request, new Set([keep]));
      index.close();
      assert.deepEqual([builds(), index.setupMs], [1, 7]);
      assert.deepEqual(left(), [true, memory, true]);
    });
    failures.row(`${tool} to reuse`, () => {
      const { builds, cache, left, request, said } = scene(tool, folder, old);
      const index = open(request, new Set([reuse]));
      assert.deepEqual(
        [index.setupMs, index.cacheDirectory],
        [undefined, memory ? cache : undefined],
      );
      index.close();
      assert.deepEqual([builds(), said], [0, [`${tool} index vue: reused`]]);
      assert.deepEqual(left(), [true, false, true]);
    });
    failures.row(`${tool} without an index to reuse`, () => {
      const { builds, cache, request } = scene(tool, folder, []);
      const missing = memory ? cache : path.join(request.directory, folder);
      for (const find of [reusable, open])
        assert.throws(() => find(request, new Set([reuse])), {
          message: `${reuse} finds no index at ${missing}`,
        });
      assert.equal(builds(), 0);
    });
    failures.row(`${tool} after a failed build`, () => {
      const failure = new Error("killed");
      for (const flag of ["", keep]) {
        const { left, request } = scene(tool, folder, [], () => {
          throw failure;
        });
        assert.throws(
          () => open(request, new Set([flag])),
          (error) => error === failure,
        );
        assert.deepEqual(left(), [false, false, false]);
      }
    });
    failures.row(`${tool} in the setup`, () => {
      const kept = (flag: string) =>
        spared(["ttsc-graph", tool], new Set([flag]));
      assert.deepEqual(kept("--all"), []);
      assert.deepEqual(kept(reuse), [folder]);
      assert.deepEqual(kept(keep), tool === "serena" ? [folder] : []);
      assert.deepEqual(spared(["ttsc-graph"], new Set([reuse, keep])), []);
    });
  }
  failures.row("serena with a kept cache", () => {
    const { builds, left, request } = scene("serena", ".serena", [
      path.join("checkout", ".serena", "cache"),
    ]);
    const index = open(request, new Set(["--keep-serena-project"]));
    index.close();
    assert.deepEqual([builds(), index.setupMs], [0, undefined]);
    assert.deepEqual(left(), [true, false, false]);
  });
  failures.throwIfFailed("a run lost an index, or left its own");
}
