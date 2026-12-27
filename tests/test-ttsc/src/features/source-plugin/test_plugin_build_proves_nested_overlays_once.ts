import assert from "node:assert/strict";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies each nested overlay proves its own digest in one copy (#3252).
 *
 * 1. Select a parent, child, grandchild and an independently pruned overlay.
 * 2. Count materializations during the cold build.
 * 3. Supply a stale digest only for the grandchild and require rejection.
 *
 * @evidence contracts/testing.md#behavioral-verification V8 counts actual copies by the native plugin workspace. A changed digest exercises the publication guard.
 * @evidence contracts/testing.md#independent-expectations The module, parent and pruned overlay require three copies. Both nested modules occur in the parent's selected population.
 * @evidence contracts/testing.md#distinguishing-cases Skipping the nested proof admits the stale digest. Recopying a nested subtree adds a call. Skipping the excluded subtree loses a manifest.
 * @evidence contracts/testing.md#execution-ownership The fixture owns its files and Go replies. The profiler belongs to this process and closes in finally.
 */
export async function test_plugin_build_proves_nested_overlays_once(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const fixture = new SourceBuildFixture();
  const parent = path.join(fixture.root, "overlay");
  const child = path.join(parent, "a");
  const grandchild = path.join(child, "nested");
  const excluded = path.join(parent, "node_modules", "peer");
  TestProject.writeFiles(parent, {
    "go.mod": "module example.com/parent\n",
    "a/go.mod": "module example.com/child\n",
    "a/nested/go.mod": "module example.com/grandchild\n",
    "a/nested/z.go": "package nested\n",
    "a/nested/a.go": "package nested\n",
    "a-other/peer.go": "package peer\n",
    "node_modules/peer/go.mod": "module example.com/peer\n",
  });
  const overlayDirs = [grandchild, child, excluded, parent];
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    fixture.build({ overlayDirs });
    const { result } = await session.post("Profiler.takePreciseCoverage");
    const copies = result
      .filter(({ url }) =>
        url.replaceAll("\\", "/").endsWith("/SourcePluginWorkspace.ts"),
      )
      .flatMap(({ functions }) => functions)
      .filter(({ functionName }) => functionName === "materialize")
      .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
    assert.equal(copies, 3, "nested overlays copied twice");
  } finally {
    session.disconnect();
  }
  assert.throws(
    () =>
      fixture.build({
        overlayDirs,
        sourceDigests: new Map([[grandchild, "stale"]]),
      }),
    /changed while it was being built/,
  );
  assert.equal(fixture.builds, 1);
}
