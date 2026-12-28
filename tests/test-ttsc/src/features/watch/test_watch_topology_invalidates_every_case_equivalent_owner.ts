import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { prepareCaseSensitiveFixture } from "../../../../utils/src/prepareCaseSensitiveFixture";

/**
 * Verifies an edit invalidates every listing that shares its registered key
 * (#3186).
 *
 * 1. Register two references with different spellings and a disjoint third. Under
 *    the sensitive policy the spellings are two files. A disk that cannot hold
 *    both says so, and the second file gets a name of its own.
 * 2. Deliver a change twice, each time followed by a root report.
 * 3. Check the exact projects asked to list again under each case policy.
 *
 * @evidence contracts/testing.md#behavioral-verification The public refresh after a recorded content edit exposes the projects whose listings were invalidated.
 * @evidence contracts/testing.md#independent-expectations Both first and second own the same member only under the insensitive policy. The third lists another file in a separate directory.
 * @evidence contracts/testing.md#distinguishing-cases Exact text loses one owner on an insensitive directory. Folding every name loses isolation on a sensitive directory; without a disk that keeps both names this is reported and not certified, and `WatchListingOwners` proves the split of the keys on every disk. Relisting everything reaches the disjoint project.
 * @evidence contracts/testing.md#execution-ownership A recorded backend delivers edits on owned files. Authored listings and directory policy observations require no compiler or native watch.
 */
export async function test_watch_topology_invalidates_every_case_equivalent_owner(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const sensitive of [false, true])
    await ledger.rowAsync(sensitive ? "sensitive" : "insensitive", () =>
      judge(sensitive),
    );
  ledger.throwIfFailed("an edit invalidated the wrong listings");
}

async function judge(sensitive: boolean): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-case-owners-"),
  );
  const write = (name: string, text: string) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const shared = write("common/shared.ts", "export const shared = 1;\n");
  const alias = sensitive
    ? write(
        prepareCaseSensitiveFixture(root).caseDistinct
          ? "common/Shared.ts"
          : "common/declared.ts",
        "export const other = 1;\n",
      )
    : path.join(root, "common", "Shared.ts");
  const main = write("app/main.ts", "export {};\n");
  const other = write("third/other.ts", "export {};\n");
  const members = new Map([
    ["app", main],
    ["first", alias],
    ["second", shared],
    ["third", other],
  ]);
  const references = ["first", "second", "third"].map((name) => {
    write(
      name + "/tsconfig.json",
      JSON.stringify({ compilerOptions: { composite: true, noEmit: true } }),
    );
    return { path: "../" + name };
  });
  const config = write("app/tsconfig.json", JSON.stringify({ references }));
  const cwd = path.dirname(config);
  const listed: string[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd, emit: false, files: [], projectRoot: cwd, tsconfig: config },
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
      const name = path.basename(path.dirname(project.path));
      listed.push(name);
      return [members.get(name)!];
    },
    () => (directory) => directory !== path.dirname(shared) || sensitive,
  );
  try {
    topology.refresh(false, [main]);
    await topology.whenIdle();
    for (let edit = 0; edit < 2; ++edit) {
      listed.length = 0;
      fs.appendFileSync(shared, "// edit\n");
      deliverWatchEvent(recorder.watchers, shared, "change");
      await topology.whenIdle();
      topology.refresh(true, [main]);
      await topology.whenIdle();
      assert.deepEqual(
        listed.sort(),
        sensitive ? ["second"] : ["first", "second"],
        "only the owners of the registered key must relist",
      );
    }
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}
