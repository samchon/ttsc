import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { pruneCacheFileRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneCacheFileRoot";
import { pruneGoBuildCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneGoBuildCacheRoot";
import { prunePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePluginCacheRoot";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a collector that ran within its interval neither resolves nor lists
 * its root again, and that a due collection takes one snapshot.
 *
 * Every launch asks each part of the cache, and every source plugin of it asks
 * again. Each question resolved the root first, and a due collection measured
 * every file twice before the program started (samchon/ttsc#2424).
 *
 * 1. Leave a marker of the current time in each part: the collector does no work.
 * 2. Leave markers that are due, absent or from the future: it resolves the root
 *    once, and lists it once.
 * 3. Collect an entry past its age and one past the byte limit from that one
 *    snapshot: the newest entry stays.
 *
 * @evidence contracts/testing.md#behavioral-verification The three production collectors run over real cache directories and report their work; the files left on disk are observed.
 * @evidence contracts/testing.md#independent-expectations The interval of a day and the authored times decide which marker is due; the authored bytes decide what a 4-byte target keeps.
 * @evidence contracts/testing.md#distinguishing-cases A recent, expired, missing and future marker separate the gate; age and size removal in one pass separate a snapshot that forgets what the first removed.
 * @evidence contracts/testing.md#execution-ownership The test owns one temporary root, passes its clock in and starts no process.
 */
export function test_cache_collection_asks_the_marker_before_any_other_work(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-cache-due-"));
  const now = Date.now();
  const hour = 60 * 60 * 1_000;
  const day = 24 * hour;

  const work: string[] = [];
  const onWork = (kind: string): void => void work.push(kind);
  const collectors: [string, string, (directory: string) => void][] = [
    [
      "files",
      ".gc-last-run",
      (directory) => pruneCacheFileRoot(directory, { now, onWork }),
    ],
    [
      "plugins",
      ".gc-last-run",
      (directory) => prunePluginCacheRoot(directory, { now, onWork }),
    ],
  ];
  const ledger = new TestFailureLedger();
  for (const [name, marker, collect] of [
    ...collectors,
    [
      "go",
      ".ttsc-gc",
      (directory: string) => pruneGoBuildCacheRoot(directory, { now, onWork }),
    ] as const,
  ])
    ledger.row(`${name}: collected within a day`, () => {
      const directory = path.join(root, name);
      fs.mkdirSync(directory);
      fs.writeFileSync(path.join(directory, marker), `${now - day + 1}\n`);
      collect(directory);
      assert.deepEqual(work.splice(0), []);
    });
  for (const [name, marker, collect] of collectors)
    for (const last of [`${now - day}\n`, undefined, `${now + 1}\n`])
      ledger.row(`${name}: marker ${last}`, () => {
        const file = path.join(root, name, marker);
        if (last === undefined) fs.rmSync(file, { force: true });
        else fs.writeFileSync(file, last);
        collect(path.join(root, name));
        assert.deepEqual(work.splice(0), [
          "resolve",
          "snapshot",
          // Only the binaries have locks beside them.
          ...(name === "plugins" ? ["locks"] : []),
        ]);
        assert.equal(fs.readFileSync(file, "utf8"), `${now}\n`);
      });

  ledger.throwIfFailed("Collectors worked when nothing or something was due");

  // One snapshot serves both removals.
  const limits = {
    force: true,
    maxBytes: 8,
    now,
    onWork,
    protectedAgeMs: 0,
    targetBytes: 4,
  };
  const ages = [31 * day, 3 * hour, 2 * hour, hour];
  const write = (file: string, age: number): string => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "data");
    const time = new Date(now - age);
    fs.utimesSync(file, time, time);
    return file;
  };
  const files = ages.map((age, index) =>
    write(path.join(root, "files", `${index}.json`), age),
  );
  pruneCacheFileRoot(path.join(root, "files"), limits);
  assert.deepEqual(files.map(fs.existsSync), [false, false, false, true]);
  const plugins = ages.map((age, index) =>
    write(path.join(root, "plugins", `${index}`, "plugin"), age),
  );
  prunePluginCacheRoot(path.join(root, "plugins"), limits);
  assert.deepEqual(plugins.map(fs.existsSync), [false, false, false, true]);
  assert.deepEqual(work, [
    ...["resolve", "snapshot"],
    ...["resolve", "snapshot", "locks"],
  ]);
}
