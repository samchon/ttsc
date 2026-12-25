import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckLookups } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckLookups";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies the watch learns from a resident host where an unresolved import
 * would appear, and starts the compiler only when no host can tell.
 *
 * The compiler loaded the whole Program a second time beside the host that held
 * it, which made the first build's memory peak (samchon/ttsc#2895).
 *
 * 1. Report a build with a missing import while a host answers: the place it names
 *    is watched, its file starts a build, and no compiler was asked.
 * 2. Answer with a file that is found by now: a build starts without an event.
 * 3. Answer nothing: the compiler is asked instead.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology reads the authored answers and opens its watchers over real files; its requests for a build are observed.
 * @evidence contracts/testing.md#independent-expectations The lines are the compiler's own sentences about the authored tree, and the missing file is the one the import names.
 * @evidence contracts/testing.md#distinguishing-cases A host that names a place, one that names a file found meanwhile and one that cannot tell. On the unrepaired code the compiler is asked every time.
 * @evidence contracts/testing.md#execution-ownership One in-process topology over a test-owned directory with recorded subscriptions; no compiler starts.
 */
export async function test_watch_topology_asks_the_resident_host_where_an_import_would_appear(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-lookups-"),
  );
  const root = path.join(base, "project");
  const main = path.join(root, "main.ts");
  const absent = path.join(base, "shared", "absent.ts");
  const found = path.join(base, "other", "found.ts");
  for (const directory of [root, path.dirname(absent), path.dirname(found)])
    fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(main, 'import "../shared/absent";\n');
  fs.writeFileSync(found, "export {};\n");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsconfig, '{"files":["main.ts"]}');
  await waitPastFileTimeSlack(base);

  const lines = [
    `======== Resolving module '../shared/absent' from '${main}'. ========`,
    `File '${absent}' does not exist.`,
    "======== Module name '../shared/absent' was not resolved. ========",
  ];
  const answers: (ResidentCheckLookups | undefined)[] = [
    { files: [], lines },
    { files: [found.replaceAll("\\", "/")], lines },
    undefined,
  ];
  const { openDirectoryWatch, openFileWatch, watchers } = recordWatchers(
    watchDirectoryThroughFsWatch,
  );
  const changes: WatchInputChange[] = [];
  let compilers = 0;
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (location, error) => {
        throw new Error(`watch error on ${location}`, { cause: error });
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
      onUnresolvedLookups: async () => answers.shift(),
    },
    openDirectoryWatch,
    openFileWatch,
    fs.readdirSync,
    () => [main],
    undefined,
    undefined,
    undefined,
    async () => {
      ++compilers;
      return { files: [main], places: [] };
    },
  );
  const report = async (imports: string): Promise<WatchInputChange[]> => {
    topology.followUnresolvedImports(imports);
    await topology.whenIdle();
    return changes.splice(0);
  };
  try {
    topology.refresh(false);
    assert.deepEqual(await report("first"), []);
    fs.writeFileSync(absent, "export {};\n");
    deliverWatchEvent(watchers, absent, "rename");
    await topology.whenIdle();
    assert.deepEqual(changes.splice(0), [
      { invalidate: true, kind: "compiler", path: absent },
    ]);
    fs.rmSync(absent);
    assert.deepEqual(await report("second"), [
      { invalidate: true, kind: "compiler", path: found },
    ]);
    assert.equal(compilers, 0, "a host that can tell starts no compiler");
    assert.deepEqual(await report("third"), []);
    assert.equal(compilers, 1, "without an answer the compiler is asked");
  } finally {
    topology.close();
  }
}
