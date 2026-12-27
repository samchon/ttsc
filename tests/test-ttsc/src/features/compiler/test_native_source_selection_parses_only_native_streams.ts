import assert from "node:assert/strict";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies that reusing selected packages parses no Go output.
 *
 * 1. Select two packages with a repeated entry and count stream parses.
 * 2. Reopen the cache and check the order, paths and work on a hit.
 *
 * @evidence contracts/testing.md#behavioral-verification The real selector reads an authored list stream and a persistent record. V8 counts stream parser calls across both loads.
 * @evidence contracts/testing.md#independent-expectations The requested entries fix the expected package order. One list command supplies one stream. The second load receives none.
 * @evidence contracts/testing.md#distinguishing-cases The cold parse verifies the counter before the hit. Two packages distinguish order and the repeated entry must remain in the result.
 * @evidence contracts/testing.md#execution-ownership A temporary project owns both stores. AuthoredGoTool answers in process. The inspector disconnects in finally.
 */
export async function test_native_source_selection_parses_only_native_streams(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-list-"));
  const source = path.join(root, "plugin");
  TestProject.writeFiles(source, {
    "go.mod": "module example.com/plugin\n",
    "cmd/main.go": "package main\n",
    "lib/rule.go": "package rule\n",
  });
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const env = { TTSC_GO_BINARY: go.binary, GOENV: "off" };
  const entries = ["./lib", "./cmd", "./lib"];
  AuthoredGoTool.settle();
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    for (const expected of [1, 0]) {
      const identities = PluginContentIdentities.open({
        projectRoot: root,
        cacheDir: path.join(root, "cache"),
        env,
      });
      assert.ok(identities);
      await session.post("Profiler.takePreciseCoverage");
      const { commands, value } = go.record(() =>
        NativeSourcePackages.inspect({
          env,
          identities,
          packages: entries.map((entry) => ({ entry })),
          pluginName: "example",
          readings: { overlays: [] },
          source,
        }),
      );
      const { result } = await session.post("Profiler.takePreciseCoverage");
      const calls = result
        .filter(({ url }) => url.endsWith("/NativeSourcePackages.ts"))
        .flatMap(({ functions }) => functions)
        .filter(({ functionName }) => functionName === "parse")
        .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
      assert.equal(commands.filter((name) => name === "list").length, expected);
      assert.deepEqual(
        value.map(({ Name, GoFiles }) => [Name, GoFiles]),
        [
          ["rule", ["rule.go"]],
          ["main", ["main.go"]],
          ["rule", ["rule.go"]],
        ],
      );
      if (expected === 0)
        assert.deepEqual(
          value.map(({ Dir }) => Dir),
          entries.map((entry) => path.resolve(source, entry)),
        );
      assert.equal(calls, expected, "one stream parse per list command");
    }
    await session.post("Profiler.stopPreciseCoverage");
  } finally {
    session.disconnect();
  }
}
