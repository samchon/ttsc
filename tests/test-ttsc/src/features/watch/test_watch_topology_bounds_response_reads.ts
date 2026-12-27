import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { CompilerArgumentsInspection } from "../../../../../packages/ttsc/src/compiler/internal/CompilerArgumentsInspection";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies that a warm report checks its response once after reuse (#3493).
 *
 * 1. List four references and calibrate the response observation count.
 * 2. Report the same root and count observations without a compiler call.
 * 3. Change the response during a listing and retry with stable contents.
 *
 * @evidence contracts/testing.md#behavioral-verification WatchTopology receives a program report. V8 counts real response observations while the listing owner records the projects asked for.
 * @evidence contracts/testing.md#independent-expectations Two observations bracket the read. One more verifies the request before reuse. A changed response invalidates the first listing before the next project runs.
 * @evidence contracts/testing.md#distinguishing-cases Per-project checks add four observations. Skipping the check between compiler calls visits the second reference. A failed refresh must leave every reference due on retry.
 * @evidence contracts/testing.md#execution-ownership A fresh worker owns its profiler, temporary project, recorded watches and listing replies. The case closes the watches and inspector.
 */
export async function test_watch_topology_bounds_response_reads(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-response-"));
  const main = path.join(root, "main.ts");
  const flags = path.join(root, "flags.txt");
  const libraries = ["a", "b", "c", "d"];
  TestProject.writeFiles(root, {
    "tsconfig.json": JSON.stringify({
      files: ["main.ts"],
      references: libraries.map((name) => ({ path: `./${name}` })),
    }),
    "main.ts": "export {};",
    "flags.txt": "--strict false",
  });
  for (const name of libraries)
    TestProject.writeFiles(path.join(root, name), {
      "tsconfig.json": '{"compilerOptions":{"composite":true}}',
      "lib.ts": "export {};",
    });
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const listed: string[] = [];
  let change = false;
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      passthrough: ["@flags.txt"],
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: () => undefined,
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    (project) => {
      const directory = path.dirname(project.path);
      listed.push(path.basename(directory));
      if (change) fs.writeFileSync(flags, "--strict true --noEmit");
      return [path.join(directory, "lib.ts")];
    },
  );
  const report = () => {
    listed.length = 0;
    topology.refresh(false, [main]);
  };
  const session = new Session();
  session.connect();
  try {
    report();
    await topology.whenIdle();
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: true,
    });
    const observations = async () => {
      const { result } = await session.post("Profiler.takePreciseCoverage");
      return result
        .filter(({ url }) =>
          url.replaceAll("\\", "/").endsWith("/CompilerArgumentsInspection.ts"),
        )
        .flatMap(({ functions }) => functions)
        .filter(({ functionName }) => functionName === "observeInputFile")
        .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
    };
    CompilerArgumentsInspection.observeInputFile(flags);
    CompilerArgumentsInspection.observeInputFile(flags);
    assert.equal(await observations(), 2, "imprecise observation counter");
    report();
    assert.deepEqual(listed, []);
    assert.equal(await observations(), 3, "rechecked cached references");
    await session.post("Profiler.stopPreciseCoverage");
    fs.writeFileSync(flags, "--strict true");
    change = true;
    assert.throws(report, /response file changed after project selection/);
    assert.deepEqual(listed, ["a"]);
    change = false;
    report();
    assert.deepEqual(listed, libraries);
    await topology.whenIdle();
  } finally {
    session.disconnect();
    topology.close();
  }
}
