import assert from "node:assert/strict";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { inlineServedSourceMap } from "../../../../../packages/ttsc/src/launcher/internal/inlineServedSourceMap";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies the source-map inliner keeps its last 128 rewrites by use, so a file
 * served again is not rewritten and a long run holds no more than that.
 *
 * 1. Fill the cache. Serve the oldest file again without decoding its map.
 * 2. Add a file and verify only the least recently used entry was evicted.
 *
 * @evidence contracts/testing.md#behavioral-verification The production inliner serves each file, and V8's own call counts tell which of them it rewrote.
 * @evidence contracts/testing.md#independent-expectations The counts follow from the stated bound of 128 and the order in which the files are served.
 * @evidence contracts/testing.md#distinguishing-cases The file used last and the one used least recently tell the kept rewrites from the dropped one, and use from arrival. What a rewrite contains belongs to `test_ttsx_inline_source_map_handles_absent_inline_and_multi_source_maps`.
 * @evidence contracts/testing.md#execution-ownership In-process unit with an inspector session of its own; no process starts.
 */
export async function test_ttsx_inline_source_map_keeps_its_latest_rewrites(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const dir = TestProject.tmpdir("ttsx-inline-map-kept-");
  const sourceFile = path.join(dir, "src", "lib.ts");
  const map = Buffer.from(
    JSON.stringify({
      version: 3,
      file: "a.js",
      sources: ["../src/lib.ts"],
      names: [],
      mappings: "AAAA",
    }),
    "utf8",
  ).toString("base64");
  const text = `exports.x = 1;\n//# sourceMappingURL=data:application/json;base64,${map}`;
  const kept = Array.from({ length: 129 }, (_, index) =>
    path.join(dir, `kept${index}.js`),
  );

  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    for (const [name, files, expected] of [
      ["as many as are kept", kept.slice(0, 128), 128],
      ["the oldest, used again", [kept[0]!], 0],
      ["one more", [kept[128]!], 1],
      ["those still kept", [kept[0]!, kept[2]!], 0],
      ["the one that left", [kept[1]!], 1],
    ] as const) {
      await session.post("Profiler.takePreciseCoverage");
      for (const file of files) inlineServedSourceMap(text, file, sourceFile);
      const { result } = await session.post("Profiler.takePreciseCoverage");
      const calls = (target: string) =>
        result
          .filter(({ url }) => url.endsWith("/inlineServedSourceMap.ts"))
          .flatMap(({ functions }) => functions)
          .filter(({ functionName }) => functionName === target)
          .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
      assert.equal(calls("rewrite"), expected, name);
      assert.equal(calls("decodeDataUri"), expected, "inline decode " + name);
    }
    await session.post("Profiler.stopPreciseCoverage");
  } finally {
    session.disconnect();
  }
}
