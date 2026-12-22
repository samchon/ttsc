import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { cleanCompilerCaches } from "../../../../../packages/ttsc/src/internal/cleanCompilerCaches";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies clean removes the Metro snapshots of this and of earlier versions,
 * and leaves what only looks like them.
 *
 * A user cleans because a result looks stale, so a snapshot that stays keeps
 * the old static key alive.
 *
 * 1. Seed both places, a recovery document of each, the unplugin records and the
 *    entries of other tools beside them.
 * 2. Clean by default, under a selected root and with an explicit directory.
 * 3. Clean a project without the shared cache directory.
 *
 * @evidence contracts/testing.md#behavioral-verification The operation behind the public method runs over real directories; the reported paths and every surviving file are asserted.
 * @evidence contracts/testing.md#independent-expectations The rows spell each removed path as the documents name it, and each kept one belongs to another owner.
 * @evidence contracts/testing.md#distinguishing-cases The current place, the old directory and its recovery document contrast with a name that only shares the prefix, another tool's directory and the unplugin records; three selections and a project that never ran Metro.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a private directory. The epoch that makes removal safe belongs to the Metro cases.
 */
export function test_clean_removes_the_metro_snapshots_of_every_version(): void {
  const project = path.join(
    TestProject.physicalPath(TestProject.tmpdir("ttsc-clean-metro-")),
    "project",
  );
  const cache = "node_modules/.cache";
  const removed = [
    `${cache}/ttsc/metro`,
    `${cache}/ttsc-metro`,
    `${cache}/ttsc-metro.unhealthy-1-00.json`,
  ];
  const snapshots = [
    `${cache}/ttsc/metro/snapshot/graph-inputs.json`,
    `${cache}/ttsc/metro/unhealthy-1-00.json`,
    `${cache}/ttsc-metro/graph-inputs.json`,
    `${cache}/ttsc-metro.unhealthy-1-00.json`,
  ];
  const kept = [
    `${cache}/ttsc-metro-other/file`,
    `${cache}/metro/file`,
    `${cache}/ttsc/unplugin/records/tsconfig.json`,
  ];
  const clean = (cacheDir?: string, env: NodeJS.ProcessEnv = {}): string[] =>
    cleanCompilerCaches({
      projectRoot: project,
      cacheDir:
        cacheDir === undefined ? undefined : path.join(project, cacheDir),
      env,
    })
      .removed.map((target) =>
        path.relative(project, target).replaceAll("\\", "/"),
      )
      .sort();

  TestProject.writeFiles(project, { "package.json": '{"private":true}' });
  assert.deepEqual(clean(), [], "a project that never ran Metro");

  const ledger = new TestFailureLedger();
  for (const [name, cacheDir, env] of [
    ["by default", undefined, {}],
    [
      "under a selected root",
      undefined,
      { TTSC_CACHE_DIR: path.join(project, "selected") },
    ],
    ["with an explicit directory", "explicit", {}],
  ] as const)
    ledger.row(name, () => {
      TestProject.writeFiles(
        project,
        Object.fromEntries([...snapshots, ...kept].map((file) => [file, "{}"])),
      );
      assert.deepEqual(clean(cacheDir, env), [...removed].sort());
      assert.deepEqual(
        [...snapshots, ...kept].filter((file) =>
          fs.existsSync(path.join(project, file)),
        ),
        kept,
      );
    });
  ledger.throwIfFailed("clean removed the wrong Metro files");
}
