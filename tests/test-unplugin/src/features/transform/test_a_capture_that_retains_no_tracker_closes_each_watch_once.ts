import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { releaseCaptureResources } from "../../../../../packages/unplugin/src/core/transform/generation/releaseCaptureResources";
import { removeCaptureScratch } from "../../../../../packages/unplugin/src/core/transform/generation/removeCaptureScratch";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the trackers of a compile open one watch each at the project's root,
 * and that a release which retains neither closes each watch once.
 *
 * Folders that no source can enter have no part in the project. A watch for
 * each of them, or one that outlives its compile, uses up the watches of the
 * system.
 *
 * 1. Walk a project beside 25 folders that its config does not include.
 * 2. Open the tracker of the project and the one of the host's inputs.
 * 3. Release both without retaining either.
 *
 * @evidence contracts/testing.md#behavioral-verification The walk, both trackers and releaseCaptureResources run over real files with a supplied watch that records its folder and each close.
 * @evidence contracts/testing.md#independent-expectations The config includes one folder of twelve files, whose text and hash the test knows. Two trackers over one tree need two recursive watches.
 * @evidence contracts/testing.md#distinguishing-cases Included against other folders, an open against a released tracker, and the scratch folder before and after.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No native watch runs; what a backend watches below the root is owned by the units of its backend.
 */
export async function test_a_capture_that_retains_no_tracker_closes_each_watch_once(): Promise<void> {
  const source = "export const value = 1;\n";
  const modules = Array.from(
    { length: 12 },
    (_, index) => `src/mod${index}.ts`,
  );
  const root = TestProject.physicalPath(
    TestProject.createProject({
      ...Object.fromEntries(modules.map((name) => [name, source])),
      ...Object.fromEntries(
        Array.from({ length: 25 }, (_, index) => [
          `assets/unused-${index}/data.json`,
          "{}\n",
        ]),
      ),
      "plugin-source/input.json": "{}\n",
      "tsconfig.json": '{"include":["src"]}',
    }),
  );
  const config = path.join(root, "tsconfig.json");
  const plugin = path.join(root, "plugin-source");
  const scratch = TestProject.tmpdir("ttsc-unretained-");
  const watches: { closed: number; directory: string; recursive: boolean }[] =
    [];
  const cache = createTtscTransformCache({
    caseSensitive: () => true,
    watch: (directory, _listener, _onError, recursive) => {
      const watch = { closed: 0, directory, recursive: recursive === true };
      watches.push(watch);
      return { close: () => void watch.closed++ };
    },
  });
  const filesystem = transformFilesystem(cache);
  const policy = {
    ...readProjectMembershipPolicy(config),
    useCaseSensitiveFileNames: true,
  };
  const trackers: TtscProjectMutationTracker[] = [];
  try {
    const walk = collectProjectInputSnapshot(
      root,
      createHostPathIdentityContext(filesystem),
      filesystem,
      undefined,
      { policy },
    );
    assert.equal(walk.complete, true);
    assert.equal(walk.directoryComplete, true);
    assert.deepEqual(walk.walkFailures, []);
    assert.deepEqual(
      walk.projectDirectories
        .map(({ path: folder, relevant }) => ({ folder, relevant }))
        .sort((left, right) => (left.folder < right.folder ? -1 : 1)),
      [
        { folder: root, relevant: true },
        { folder: path.join(root, "src"), relevant: true },
      ],
    );
    const digest = createHash("sha256").update(source).digest("hex");
    assert.deepEqual(
      { ...walk.hashes },
      Object.fromEntries(modules.map((name) => [name, digest])),
    );

    const project = await createProjectMutationTracker(
      walk.projectDirectories,
      new Set(modules.map((name) => path.join(root, name))),
      filesystem,
      policy,
    );
    trackers.push(project);
    const host = await createHostInputMutationTracker(
      [config, plugin],
      filesystem,
      new Set([config, plugin]),
      "all",
      root,
      new Map<string, "tree">([[plugin, "tree"]]),
    );
    trackers.push(host);
    const ledger = new TestFailureLedger();
    for (const [index, tracker] of trackers.entries()) {
      ledger.row(`open tracker ${index}`, () => {
        assert.equal(tracker.failed, false);
        assert.equal(tracker.contentAuthoritative, false);
      });
    }
    const open = { closed: 0, directory: root, recursive: true };
    assert.deepEqual(watches, [open, open], "one watch for each tracker");

    await releaseCaptureResources({
      captureFailed: false,
      host,
      project,
      retainCandidate: false,
      retainClockReference: false,
      retainHost: false,
      retainProject: false,
      scratchDirectory: scratch,
    });
    assert.deepEqual(
      watches.map((watch) => watch.closed),
      [1, 1],
    );
    for (const [index, tracker] of trackers.entries()) {
      ledger.row(`released tracker ${index}`, () => {
        assert.equal(tracker.failed, true, "a closed tracker proves nothing");
      });
    }
    ledger.throwIfFailed("tracker open/release state rows failed");
    assert.equal(fs.existsSync(scratch), false);
  } finally {
    for (const tracker of trackers) tracker.close();
    resetTtscTransformCache(cache);
    await removeCaptureScratch(scratch);
  }
}
