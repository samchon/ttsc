import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeTrash } from "../../../../../packages/ttsc/src/internal/RuntimeTrash";
import { pruneCacheFileRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneCacheFileRoot";
import { recordCacheFileUse } from "../../../../../packages/ttsc/src/plugin/internal/source/recordCacheFileUse";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies every kind of entry a cache part holds leaves it by its age and by
 * its own size.
 *
 * Answers are single files, a build identity registers its variable sets below
 * a directory, and a ttsx run parks a build as a directory. A kind the
 * collector does not see stays forever (samchon/ttsc#1562, #1859, #1870), and a
 * parked build counted as zero bytes exceeds the ceiling without bound.
 *
 * 1. Seed unused and used files, a staging file a crashed writer left, and
 *    variable sets of an abandoned and of a used identity; collect by age.
 * 2. Seed a 10-byte record used 3 hours ago and two parked builds of 20 bytes,
 *    parked 2 hours ago and now; collect with a 35-byte ceiling and a 25-byte
 *    target.
 *
 * @evidence contracts/testing.md#behavioral-verification pruneCacheFileRoot and recordCacheFileUse run over real store trees; the files, their directories and the trash are observed afterwards.
 * @evidence contracts/testing.md#independent-expectations The 30-day age and the authored times decide the first pass. The authored sizes total 50 bytes, so oldest-first eviction reaches the target only when a parked build counts its nested files.
 * @evidence contracts/testing.md#distinguishing-cases An unused against a reused and a recent entry, a staging file, a directory emptied of its sets against one that keeps a set, and an old against a protected parked build. The interval marker belongs to test_cache_collection_asks_the_marker_before_any_other_work.
 * @evidence contracts/testing.md#execution-ownership A unit over two temporary directories whose times are set with utimes; no process starts.
 */
export function test_prunecachefileroot_collects_every_kind_of_entry_by_age_and_size(): void {
  const now = Date.now();
  const hour = 60 * 60 * 1_000;
  const day = 24 * hour;
  const touch = (target: string, age: number): void => {
    const time = new Date(now - age);
    fs.utimesSync(target, time, time);
  };
  const seed = (root: string, name: string, age: number): string => {
    const file = path.join(root, ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "0123456789");
    touch(file, age);
    return file;
  };

  // 1. By age.
  const aged = TestProject.tmpdir("ttsc-cache-aged-");
  const gone = [
    seed(aged, "unused.json", 31 * day),
    seed(aged, "unused.json.123.abc.tmp", 31 * day),
    seed(aged, "abandoned.environment/a.json", 40 * day),
    seed(aged, "used.environment/b.json", 40 * day),
  ];
  const reused = seed(aged, "reused.json", 31 * day);
  const kept = [
    reused,
    seed(aged, "fresh.json", 0),
    seed(aged, "used.environment/c.json", 0),
  ];
  recordCacheFileUse(reused);
  // A time a moved clock left ahead is no recent use, and it would never age.
  const minute = 60_000;
  for (const [age, recorded] of [
    [minute, false],
    [30 * minute, true],
    [-day, true],
  ] as const) {
    const file = seed(aged, "used.json", age);
    const before = fs.statSync(file).mtimeMs;
    recordCacheFileUse(file);
    assert.equal(fs.statSync(file).mtimeMs !== before, recorded, `${age}`);
  }
  pruneCacheFileRoot(aged, { force: true, now });
  for (const file of gone) assert.equal(fs.existsSync(file), false, file);
  for (const file of kept) assert.equal(fs.existsSync(file), true, file);
  assert.equal(
    fs.existsSync(path.join(aged, "abandoned.environment")),
    false,
    "a directory its sets all left is removed",
  );

  // 2. By size.
  const sized = TestProject.tmpdir("ttsc-cache-sized-");
  const record = seed(sized, "a.json", 3 * hour);
  const parked = (name: string, age: number): string => {
    const directory = path.join(sized, "key.pending", name);
    seed(directory, "outputs/src/main.js", 0);
    seed(directory, "job.json", 0);
    touch(directory, age);
    return directory;
  };
  const older = parked("1-1-a", 2 * hour);
  const newer = parked("2-1-b", 0);
  pruneCacheFileRoot(sized, {
    force: true,
    maxBytes: 35,
    now,
    protectedAgeMs: hour / 2,
    targetBytes: 25,
  });
  assert.equal(fs.existsSync(record), false);
  assert.equal(fs.existsSync(older), false, "the older parked build left");
  assert.equal(
    fs.readdirSync(path.join(sized, RuntimeTrash.DIRNAME)).length,
    1,
    "it left by a rename, which a run adopting it cannot see half done",
  );
  assert.equal(
    fs.readFileSync(path.join(newer, "outputs", "src", "main.js"), "utf8"),
    "0123456789",
    "the protected parked build is intact",
  );
}
