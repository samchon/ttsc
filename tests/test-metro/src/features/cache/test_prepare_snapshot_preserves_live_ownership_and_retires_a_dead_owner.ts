import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { prepareSnapshot } from "../../../../../packages/metro/src/core/fingerprint";
import { TestDirectoryLock } from "../../../../utils/src/TestDirectoryLock";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createBareProject } from "../../internal/metro-cache";

/**
 * Verifies snapshot preparation leaves the lock to a holder that may live, and
 * takes it at once from one that ended.
 *
 * Every run that meets the lock starts with a cold cache. A lock that outlived
 * its holder would cost each start its results, and one taken from a holder at
 * work would let two compactions write one snapshot.
 *
 * 1. Hold the lock in this process, in one of another process table and in one
 *    that its record does not name, each an hour before and after a day.
 *    Require a private token and an untouched snapshot, then a merge by the
 *    next run.
 * 2. Leave the lock of an ended process, and one that a power loss emptied, with a
 *    document in it. Require the same run to merge and to remove the rest.
 * 3. Leave everything else a killed process leaves, an hour before and after a
 *    day. Require only the run that has the lock to remove only the old ones.
 * 4. Take the lock from a running preparation before it writes its document,
 *    between its ownership check and the publication, and after the
 *    publication. Require the document and the lock of the successor and the
 *    worker file to stay, and the next run to merge what both had.
 *
 * @evidence contracts/testing.md#behavioral-verification The real preparation runs over a real directory. The token it returns, the main document, the worker files and the holder of the lock are what a later run and a reader meet.
 * @evidence contracts/testing.md#independent-expectations The recorded paths are authored by each row, and a day is the documented age. The system itself reports the pid of the ended holder absent. A run that may reuse nothing starts with "nonce:".
 * @evidence contracts/testing.md#distinguishing-cases An unreadable record keeps its lock where an emptied one frees it. Each age stands on both sides of the day, and a file of another tool stays at any age. The takeover comes at each step at which the former holder could still overwrite its successor.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on one temporary project. The lock itself acts for the other process, and no second process runs.
 */
export function test_prepare_snapshot_preserves_live_ownership_and_retires_a_dead_owner(): void {
  const nonce = /^nonce:[a-f0-9]{32}$/;
  const reusable = /^[a-f0-9]{32}$/;
  const ledger = new TestFailureLedger();
  const root = createBareProject();
  const cache = path.join(root, "node_modules/.cache/ttsc/metro");
  const directory = path.join(cache, "snapshot");
  const mainFile = path.join(directory, "graph-inputs.json");
  const lock = path.join(directory, "snapshot-compaction.lock.v3");
  const current = path.join(lock, "current");
  const owner = path.join(current, "owner.json");
  const main = (): { id: string; projects: string[] } =>
    JSON.parse(fs.readFileSync(mainFile, "utf8"));
  const workers = (): string[] =>
    fs
      .readdirSync(directory)
      .filter((name) => name.startsWith("graph-inputs.worker-"));
  const age = (file: string, hours: number): void => {
    const time = new Date(Date.now() - hours * 3_600_000);
    fs.utimesSync(file, time, time);
  };
  let records = 0;
  /** A worker records a project that no run has seen. */
  const record = (): string => {
    const project = path.join(root, "..", `${++records}`, "tsconfig.json");
    fs.writeFileSync(
      path.join(directory, "graph-inputs.worker-row.json"),
      JSON.stringify({ projects: [project], version: 8 }),
    );
    return project;
  };
  /** This run has the lock, and takes in what is recorded. */
  const merges = (id: string | undefined, ...projects: string[]): void => {
    assert.match(prepareSnapshot(root), reusable);
    if (id !== undefined) assert.equal(main().id, id);
    assert.deepEqual(
      projects.filter((project) => !main().projects.includes(project)),
      [],
    );
    assert.deepEqual(workers(), []);
    assert.equal(TestDirectoryLock.holder(lock), undefined);
  };

  try {
    assert.match(prepareSnapshot(root), reusable);

    for (const [name, change] of [
      ["this process", () => undefined],
      [
        "a process of another table",
        () =>
          TestDirectoryLock.rewrite(lock, {
            hostname: "elsewhere",
            pid: TestDirectoryLock.ABSENT_PID,
            scope: "another table",
          }),
      ],
      ["nobody by name", () => fs.writeFileSync(owner, "null")],
    ] as const)
      for (const [hours, stays] of [
        [23, true],
        [25, false],
      ] as const)
        ledger.row(`held by ${name} for ${hours} hours`, () => {
          const project = record();
          const before = main();
          const generation = TestDirectoryLock.succeed(lock);
          change();
          age(owner, hours);
          age(TestDirectoryLock.sign(lock), hours);
          assert.match(prepareSnapshot(root), nonce);
          assert.deepEqual(main(), before);
          assert.deepEqual(workers(), ["graph-inputs.worker-row.json"]);
          assert.equal(
            TestDirectoryLock.holder(lock),
            stays ? generation : undefined,
          );
          if (stays) TestDirectoryLock.free(lock);
          merges(before.id, project);
        });

    // Only a process that is certainly absent may stand for an ended one.
    assert.throws(() => process.kill(TestDirectoryLock.ABSENT_PID, 0), {
      code: "ESRCH",
    });
    for (const [name, change] of [
      [
        "an ended process",
        () =>
          TestDirectoryLock.rewrite(lock, {
            pid: TestDirectoryLock.ABSENT_PID,
          }),
      ],
      ["a machine that lost its power", () => fs.writeFileSync(owner, "")],
    ] as const)
      ledger.row(`left by ${name}`, () => {
        const project = record();
        const { id } = main();
        const generation = TestDirectoryLock.succeed(lock);
        change();
        fs.writeFileSync(path.join(current, `main-${generation}.json`), "{}");
        merges(id, project);
        assert.deepEqual(
          fs
            .readdirSync(path.join(lock, "retired"))
            .filter((each) => each.startsWith(generation)),
          [],
          "nothing of the former holder stays",
        );
      });

    for (const [hours, stays] of [
      [23, true],
      [25, false],
    ] as const)
      ledger.row(`other leftovers of ${hours} hours`, () => {
        const foreign = path.join(cache, "another-tool.tmp");
        const leftovers = [
          path.join(directory, "snapshot-compaction.lock"),
          path.join(directory, ".snapshot-compaction-1-token"),
          path.join(directory, ".snapshot-compaction-released-token"),
          path.join(directory, ".snapshot-compaction-stale-token"),
          path.join(directory, "graph-inputs.json.0.tmp"),
          path.join(cache, "unhealthy-0.json.0.tmp"),
        ];
        for (const file of [...leftovers, foreign]) {
          if (file.endsWith(".tmp")) fs.writeFileSync(file, "{");
          else {
            fs.mkdirSync(file);
            fs.writeFileSync(path.join(file, "owner.json"), "{}");
          }
          age(file, hours);
        }
        const kept = (): string[] =>
          [...leftovers, foreign].filter((file) => fs.existsSync(file));
        try {
          TestDirectoryLock.succeed(lock);
          assert.match(prepareSnapshot(root), nonce);
          assert.deepEqual(kept(), [...leftovers, foreign], "without the lock");
          TestDirectoryLock.free(lock);
          merges(main().id);
          assert.deepEqual(kept(), [...(stays ? leftovers : []), foreign]);
        } finally {
          for (const file of kept()) fs.rmSync(file, { recursive: true });
        }
      });

    for (const moment of [
      "before the document is written",
      "between the ownership check and the publication",
      "after the publication",
    ] as const)
      ledger.row(`taken ${moment}`, () => {
        const project = record();
        const before = main();
        const other = path.join(root, "..", `${records}-peer`, "tsconfig.json");
        const published = JSON.stringify({
          ...before,
          projects: [...before.projects, other].sort(),
        });
        const successors: string[] = [];
        const take = (): void => {
          successors.push(TestDirectoryLock.succeed(lock));
          fs.writeFileSync(mainFile, published);
        };
        const run = prepareSnapshot(root, {
          mkdirSync: fs.mkdirSync,
          renameSync: (from, to) => {
            if (moment.startsWith("between") && to === mainFile) take();
            fs.renameSync(from, to);
            if (moment.startsWith("after") && to === mainFile) take();
          },
          rmSync: fs.rmSync,
          writeFileSync: (file, data, options) => {
            if (
              moment.startsWith("before") &&
              path.dirname(String(file)) === current
            )
              take();
            fs.writeFileSync(file, data, options);
          },
        });
        assert.match(run, nonce);
        assert.equal(fs.readFileSync(mainFile, "utf8"), published);
        assert.equal(workers().length, 1, "no file is removed");
        assert.deepEqual([TestDirectoryLock.holder(lock)], successors);
        assert.deepEqual(
          fs.readdirSync(current).sort(),
          ["generation", "owner.json"],
          "nothing of the former holder is in the lock",
        );
        TestDirectoryLock.free(lock);
        merges(undefined, project, other);
      });
  } finally {
    // Windows removes no directory of a holder that a failed row left.
    if (TestDirectoryLock.holder(lock) !== undefined)
      TestDirectoryLock.free(lock);
    fs.rmSync(root, { force: true, recursive: true });
  }
  ledger.throwIfFailed("a preparation misjudged the holder of the lock");
}
