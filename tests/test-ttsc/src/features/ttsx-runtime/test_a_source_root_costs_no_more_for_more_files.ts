import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { CompilerRootNames } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerRootNames";
import { readJsoncFile } from "../../../../../packages/ttsc/src/compiler/internal/project/readJsoncFile";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies the source root of a project takes no more work when a directory
 * holds more sources, because each run of `ttsx` derives it again.
 *
 * All files of one directory have the same parent, yet each of them was once
 * compared with the common root (samchon/ttsc#3059).
 *
 * 1. Derive the root of two directories with one source each, and count the
 *    containment checks and the reads of the config.
 * 2. Add 64 sources to one of them, and require the same root and the same counts.
 *
 * @evidence contracts/testing.md#behavioral-verification The production walk reads a temporary project. V8 counts its containment checks, and the case supplies and counts the reads of the config.
 * @evidence contracts/testing.md#independent-expectations The added files lie in a directory that the root covers already, so they cannot change the answer or its cost.
 * @evidence contracts/testing.md#distinguishing-cases The same directories with one file and with 65; at least one check must be counted, so an empty count does not pass.
 * @evidence contracts/testing.md#execution-ownership The case runs in a worker of its own, because the counts belong to its isolate, and disconnects the inspector in finally. No compiler starts.
 */
export async function test_a_source_root_costs_no_more_for_more_files(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.createProject({
    "tsconfig.json": JSON.stringify({ include: ["src", "other"] }),
    "src/main.ts": "export const value = 1;\n",
    "other/extra.ts": "export const extra = 1;\n",
  });
  const config = path.join(root, "tsconfig.json");
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    const measure = async () => {
      const parsed = readJsoncFile(config);
      let reads = 0;
      await session.post("Profiler.takePreciseCoverage");
      const common = CompilerRootNames.sourceRoot([config], () => {
        ++reads;
        return parsed;
      });
      const { result } = await session.post("Profiler.takePreciseCoverage");
      assert.equal(common, root);
      const checks = result
        .filter(({ url }) => url.endsWith("/isPathWithin.ts"))
        .flatMap(({ functions }) => functions)
        .filter(({ functionName }) => functionName === "isPathWithin")
        .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
      assert.ok(checks > 0);
      return { checks, reads };
    };
    const small = await measure();
    assert.ok(small.reads <= 2, `${small.reads} reads of the config`);
    for (let i = 0; i < 64; i++)
      fs.writeFileSync(path.join(root, "other", `extra-${i}.ts`), "");
    assert.deepEqual(await measure(), small, "root work grew per file");
    await session.post("Profiler.stopPreciseCoverage");
  } finally {
    session.disconnect();
  }
}
