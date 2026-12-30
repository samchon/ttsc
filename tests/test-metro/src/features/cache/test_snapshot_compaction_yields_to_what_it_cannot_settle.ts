import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  prepareSnapshot,
  readSnapshotState,
} from "../../../../../packages/metro/src/core/fingerprint";
import { TestDirectoryLock } from "../../../../utils/src/TestDirectoryLock";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createBareProject } from "../../internal/metro-cache";

/**
 * Verifies a compaction that meets another process or a refusal loses no
 * recorded project, and that the next one finishes its work.
 *
 * Metro starts beside other Metro processes and after killed ones. A start that
 * went on over a file it could not move or read would publish a snapshot
 * without the project in it, and results of that project would then be reused
 * while they are stale.
 *
 * 1. Record one project in a worker file.
 * 2. Take the lock while the compaction moves its own there, refuse the move as a
 *    held lock does, and let it fail in another way.
 * 3. Refuse the move of the worker file, and let another process take the file.
 * 4. Put a link to nothing and a directory where recovery documents belong. Remove
 *    the snapshot directory below the lock, and leave links to nothing of two
 *    ages among the leftovers and the run baselines. Remove both of two
 *    leftovers when the first has its turn.
 * 5. Prepare again without the obstacle, and read the merged snapshot.
 *
 * @evidence contracts/testing.md#behavioral-verification The real preparation runs on a real directory. The injected operations delegate to Node and act at one named move.
 * @evidence contracts/testing.md#independent-expectations The recorded path, the main epoch before each row and the names on disk are the expected state. A run that may reuse nothing starts with "nonce:".
 * @evidence contracts/testing.md#distinguishing-cases A lock that another process has, or that is refused like a held one, leaves no recovery document, and one that fails leaves one. A worker file that vanished costs nothing, and one that stays costs the run its reuse. A recovery document that cannot be read is swept, and one that never settles stops the run.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on temporary projects. No second process runs.
 */
export function test_snapshot_compaction_yields_to_what_it_cannot_settle(): void {
  const ledger = new TestFailureLedger();
  const nonce = /^nonce:[a-f0-9]{32}$/;
  const reusable = /^[a-f0-9]{32}$/;
  const setup = () => {
    const root = createBareProject();
    assert.match(prepareSnapshot(root), reusable);
    const cache = path.join(root, "node_modules/.cache/ttsc/metro");
    const directory = path.join(cache, "snapshot");
    const recorded = path.join(root, "..", "elsewhere", "tsconfig.json");
    const worker = path.join(directory, "graph-inputs.worker-row.json");
    fs.writeFileSync(
      worker,
      JSON.stringify({ projects: [recorded], version: 8 }),
    );
    const main = (): { id: string; projects: string[] } =>
      JSON.parse(
        fs.readFileSync(path.join(directory, "graph-inputs.json"), "utf8"),
      );
    const { id } = main();
    const lock = path.join(directory, "snapshot-compaction.lock.v3");
    return {
      cache,
      /** The place that the lock of a holder has. */
      current: path.join(lock, "current"),
      directory,
      id,
      lock,
      main,
      /** What a compaction leaves while it holds or awaits the lock. */
      pending: () =>
        fs
          .readdirSync(lock)
          .filter((name) => /^(?:candidate|current|holder)/.test(name)),
      /** Prepare with a move that `rename` decides. */
      prepare: (
        rename: typeof fs.renameSync,
        remove: typeof fs.rmSync = fs.rmSync,
      ) =>
        prepareSnapshot(root, {
          mkdirSync: fs.mkdirSync,
          renameSync: rename,
          rmSync: remove,
          writeFileSync: fs.writeFileSync,
        }),
      recorded,
      root,
      /** A start without the obstacle takes the recorded project in. */
      settles: (epoch: "kept" | "new") => {
        assert.match(prepareSnapshot(root), reusable);
        assert.deepEqual(main().projects, [recorded]);
        assert.equal(main().id === id, epoch === "kept");
        assert.deepEqual(readSnapshotState(root), {
          id: main().id,
          projects: [recorded],
        });
        assert.deepEqual(fs.readdirSync(cache), ["snapshot"]);
      },
      worker,
    };
  };
  const refuse = (code = "EACCES"): never => {
    throw Object.assign(new Error("refused"), { code });
  };

  ledger.row("another start takes the lock first", () => {
    const { cache, current, id, lock, main, prepare, settles, worker } =
      setup();
    const holders: string[] = [];
    const run = prepare((from, to) => {
      if (to === current) holders.push(TestDirectoryLock.succeed(lock));
      fs.renameSync(from, to);
    });
    assert.match(run, nonce);
    assert.deepEqual([TestDirectoryLock.holder(lock)], holders);
    assert.deepEqual(fs.readdirSync(cache), ["snapshot"]);
    assert.equal(fs.existsSync(worker), true);
    assert.equal(main().id, id);
    TestDirectoryLock.free(lock);
    settles("kept");
  });
  for (const [code, entries, epoch] of [
    ["EACCES", 1, "kept"],
    ["EIO", 2, "new"],
  ] as const)
    ledger.row(`the lock is refused with ${code}`, () => {
      const { cache, id, main, pending, prepare, settles, worker } = setup();
      assert.match(
        prepare(() => refuse(code)),
        nonce,
      );
      assert.deepEqual(pending(), []);
      assert.equal(fs.readdirSync(cache).length, entries);
      assert.equal(fs.existsSync(worker), true);
      assert.equal(main().id, id);
      settles(epoch);
    });
  ledger.row("the move of a worker file is refused", () => {
    const { id, main, pending, prepare, settles, worker } = setup();
    const run = prepare((from, to) =>
      from === worker ? refuse() : fs.renameSync(from, to),
    );
    assert.match(run, nonce);
    assert.deepEqual(pending(), [], "the lock is released");
    assert.equal(fs.existsSync(worker), true);
    assert.equal(main().id, id);
    settles("new");
  });
  ledger.row("a worker file is gone before its move", () => {
    const { id, main, prepare, worker } = setup();
    const run = prepare((from, to) => {
      if (from === worker) fs.rmSync(worker);
      fs.renameSync(from, to);
    });
    assert.match(run, reusable, "whoever took it answers for it");
    assert.deepEqual(main().projects, []);
    assert.equal(main().id, id);
  });

  ledger.row("a recovery document that never settles", () => {
    const { cache, id, main, root, settles } = setup();
    const lost = path.join(cache, "unhealthy-lost.json");
    // A junction needs no privilege on Windows, and is a plain link elsewhere.
    fs.symlinkSync(path.join(cache, "nothing"), lost, "junction");
    assert.equal(readSnapshotState(root), undefined);
    assert.match(prepareSnapshot(root), nonce);
    assert.equal(main().id, id);
    assert.deepEqual(main().projects, []);
    fs.unlinkSync(lost);
    settles("new");
  });
  ledger.row("a recovery document that cannot be read", () => {
    const { cache, root, settles } = setup();
    fs.mkdirSync(path.join(cache, "unhealthy-directory.json"));
    assert.equal(readSnapshotState(root), undefined);
    settles("new");
  });
  for (const moment of ["claims a worker", "publishes"])
    ledger.row(`the directory is removed before it ${moment}`, () => {
      const { current, directory, main, prepare, root } = setup();
      const target =
        moment === "publishes"
          ? path.join(directory, "graph-inputs.json")
          : current;
      let removed = 0;
      const run = prepare((from, to) => {
        fs.renameSync(from, to);
        if (to !== target) return;
        removed += 1;
        // Windows stops at the file by which a holder shows that it lives, and
        // that failure ends the compaction as well.
        fs.rmSync(directory, { recursive: true });
      });
      assert.equal(removed, 1);
      assert.match(run, nonce);
      assert.match(prepareSnapshot(root), reusable);
      assert.equal(readSnapshotState(root)?.id, main().id);
    });
  ledger.row("links that lead nowhere", () => {
    const { directory, prepare } = setup();
    const link = (name: string, days: number): string => {
      const file = path.join(directory, name);
      fs.symlinkSync(path.join(directory, "nothing"), file, "junction");
      const time = new Date(Date.now() - days * 24 * 3_600_000);
      fs.lutimesSync(file, time, time);
      return file;
    };
    const old = [
      link("graph-inputs.json.old.tmp", 2),
      link(`key-baseline-${"6".repeat(32)}.json`, 8),
    ];
    link("graph-inputs.json.young.tmp", 0);
    link(`key-baseline-${"7".repeat(32)}.json`, 6);
    const removed: string[] = [];
    const run = prepare(fs.renameSync, (file, options) => {
      removed.push(String(file));
      fs.rmSync(file, options);
    });
    assert.match(run, reusable);
    assert.deepEqual(
      removed.filter((file) => /\.tmp$|key-baseline/.test(file)),
      old,
      "a link is as old as itself, not as what it names",
    );
  });
  ledger.row("a leftover that is gone before its turn", () => {
    const { directory, id, main, prepare, recorded } = setup();
    const old = ["first", "second"].map((name) => {
      const file = path.join(directory, `graph-inputs.json.${name}.tmp`);
      fs.writeFileSync(file, "{}");
      const time = new Date(Date.now() - 2 * 24 * 3_600_000);
      fs.utimesSync(file, time, time);
      return file;
    });
    let removals = 0;
    const run = prepare(fs.renameSync, (file, options) => {
      if (!old.includes(String(file))) return fs.rmSync(file, options);
      removals += 1;
      for (const each of old) fs.rmSync(each);
    });
    assert.equal(removals, 1);
    assert.match(run, reusable, "its absence costs nothing");
    assert.equal(main().id, id);
    assert.deepEqual(main().projects, [recorded]);
  });
  ledger.throwIfFailed("a compaction went on over what it could not settle");
}
