import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that an analysis-only watch skips per-source compiler output
 * inference even when the root project references a composite project with an
 * explicit `outDir`.
 *
 * 1. Create a `noEmit: true` root project referencing a `composite: true` project
 *    whose `outDir` is `dist`.
 * 2. Start `WatchTopology` on the root project without `--emit`, and declare a
 *    file matching the referenced project's inferred output path as a project
 *    input.
 * 3. Edit that file and deliver its watch event, requiring the analysis-only watch
 *    to report it rather than suppressing it as an emitted product.
 * 4. Confirm the same path stays suppressed when watching the composite project
 *    itself in emit mode.
 *
 * @evidence contracts/testing.md#behavioral-verification Real WatchTopology config parsing, reference traversal and project-input event classification decide whether edits to the inferred output path report or stay quiet.
 * @evidence contracts/testing.md#independent-expectations Authored noEmit and composite tsconfig options determine that analysis-only watches emit no per-source files while an emitting composite watch owns its outDir products.
 * @evidence contracts/testing.md#distinguishing-cases Analysis-only root referencing an emitting composite project versus an emitting watch of the composite project itself distinguish skipped inference from real output suppression.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary project and recorded directory watchers without spawning a compiler or OS watcher.
 */
export async function test_analysis_watch_skips_inferred_compiler_outputs(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { noEmit: true, types: [] },
        files: ["src/index.ts"],
        references: [{ path: "./dep" }],
      }),
      "src/index.ts": 'export { dep } from "../dep/src/util";\n',
      "dep/tsconfig.json": JSON.stringify({
        compilerOptions: {
          composite: true,
          declaration: true,
          outDir: "dist",
          rootDir: "src",
          types: [],
        },
        files: ["src/util.ts"],
      }),
      "dep/src/util.ts": "export const dep = 1;\n",
      "dep/dist/util.js": "export const dep = 1;\n",
    }),
  );
  const rootFile = path.join(root, "src", "index.ts");
  const depRoot = path.join(root, "dep");
  const depFile = path.join(depRoot, "src", "util.ts");
  const inferredProduct = path.join(depRoot, "dist", "util.js");

  const startWatch = (
    cwd: string,
    tsconfig: string,
    emit: boolean | undefined,
  ) => {
    const changes: WatchInputChange[] = [];
    const recorded = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      { cwd, emit, files: [], projectRoot: cwd, tsconfig },
      {
        onError: (location, error) => {
          throw new Error(`watch error on ${location}`, { cause: error });
        },
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => undefined,
      },
      recorded.openDirectoryWatch,
      recorded.openFileWatch,
      fs.readdirSync,
      (project) =>
        path.resolve(project.root) === depRoot ? [depFile] : [rootFile],
    );
    topology.refresh(false);
    topology.setProjectInputs({
      root: cwd,
      files: [inferredProduct],
      globs: [],
    });
    return { changes, topology, watchers: recorded.watchers };
  };

  // Analysis-only root (noEmit: true) referencing a composite project:
  // inferredProduct must NOT be classified as a compiler output.
  const analysis = startWatch(
    root,
    path.join(root, "tsconfig.json"),
    undefined,
  );
  try {
    fs.writeFileSync(inferredProduct, "export const dep = 2;\n", "utf8");
    deliverWatchEvent(analysis.watchers, inferredProduct, "change");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(
      analysis.changes.some(
        (change) =>
          change.kind === "project" &&
          change.path !== undefined &&
          path.resolve(change.path) === inferredProduct,
      ),
      `expected analysis-only watch to report ${inferredProduct}, got ${JSON.stringify(analysis.changes)}`,
    );
  } finally {
    analysis.topology.close();
  }

  // Control: emitting watch on the composite project itself suppresses its own
  // inferred output file in outDir (either by skipping outDir watch coverage or
  // by filtering events delivered under it).
  const emitting = startWatch(
    depRoot,
    path.join(depRoot, "tsconfig.json"),
    true,
  );
  try {
    fs.writeFileSync(inferredProduct, "export const dep = 3;\n", "utf8");
    const observed = emitting.watchers.some((watcher) => {
      if (!watcher.active) return false;
      const relative = path.relative(watcher.location, inferredProduct);
      return (
        relative === "" ||
        relative === path.basename(inferredProduct) ||
        (watcher.recursive &&
          !relative.startsWith("..") &&
          !path.isAbsolute(relative))
      );
    });
    if (observed)
      deliverWatchEvent(emitting.watchers, inferredProduct, "change");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(
      emitting.changes.length,
      0,
      `expected emitting watch to suppress ${inferredProduct}, got ${JSON.stringify(emitting.changes)}`,
    );
  } finally {
    emitting.topology.close();
  }
}
