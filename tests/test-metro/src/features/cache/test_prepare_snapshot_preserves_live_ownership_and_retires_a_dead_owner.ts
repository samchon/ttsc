import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { createBareProject } from "../../internal/metro-cache";
import { TestMetroRuntime } from "../../internal/metro-runtime";

/**
 * Verifies snapshot preparation preserves live ownership and retires a dead
 * owner before a later preparation merges the pending worker.
 *
 * A live compactor owns the main snapshot and worker documents. Discovering a
 * dead owner retires only its lock; that discovery run still takes a private
 * token, leaving the next preparation to publish the worker observation.
 *
 * 1. Prepare a bare project and write one version-five worker document.
 * 2. Hold the lock with this process's PID and assert a private token without
 *    changing the epoch or pending worker.
 * 3. Hold it with an owner of another process table, whose lock stays until it is
 *    a day old. So does the lock of a pid that lives and one with an empty
 *    record. Leave a young and an old copy of everything a killed process
 *    leaves; only the preparation that takes the lock removes the old ones.
 * 4. Replace the owner with a process the system reports gone, verify retirement
 *    and retained work, then prepare again and verify the unchanged epoch and
 *    merge.
 * 5. Take the lock from a running preparation before it writes its document,
 *    between its ownership check and the publication, and after the
 *    publication. Require the successor's document, its lock and every worker
 *    file to stay.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls source fingerprint.prepareSnapshot directly over a real temporary directory. Live ownership produces nonce: plus 32 hex digits without rewriting the main epoch or removing the worker. A proven-dead owner produces the same token grammar, retires the fixed lock to its token-named quarantine and retains the worker; a later preparation keeps the epoch, includes the recorded path and removes every worker document.
 * @evidence contracts/testing.md#independent-expectations The current PID and an id above every system's limit establish ownership inputs independently of prepareSnapshot. Only ESRCH from a separate signal-zero query establishes the departed PID is absent; success, EPERM and every other error fail that premise. Literal version-five document fields, owner tokens, nonce grammar and the recorded path establish the expected state transitions. Epoch equality checks preservation, not the implementation's epoch-generation algorithm.
 * @evidence contracts/testing.md#distinguishing-cases Live ownership contrasts proven-dead ownership and the subsequent successful merge. The dead-owner discovery itself must not consume the worker. An inconclusive native query fails preparation of this case rather than being treated as death or skipped. An empty record and a living pid each stand an hour before and after the day, as does every leftover beside another tool's file. Competing reapers and real concurrent 150-round compaction are not exercised here.
 * @evidence contracts/testing.md#execution-ownership Source unit discovered as this exported test under src/features/cache. It invokes the authored fingerprint operation in-process through TestMetroRuntime. No process runs. The owned temporary root is removed in finally. This case does not replace the shipped-package or concurrent-process E2E boundaries.
 */
export const test_prepare_snapshot_preserves_live_ownership_and_retires_a_dead_owner =
  async () => {
    const root = createBareProject();
    try {
      const fingerprint = await TestMetroRuntime.loadFingerprint();
      const directory = path.join(
        root,
        "node_modules/.cache/ttsc/metro/snapshot",
      );
      const mainFile = path.join(directory, "graph-inputs.json");
      const workerName = "graph-inputs.worker-test.json";
      const lock = path.join(directory, "snapshot-compaction.lock");
      fingerprint.prepareSnapshot(root);
      const identity = JSON.parse(fs.readFileSync(mainFile, "utf8")).id;
      assert.match(identity, /^[a-f0-9]{32}$/);
      const recorded = path.join(root, "..", "somewhere", "external.d.ts");
      const worker = {
        files: [recorded],
        tainted: false,
        trees: [],
        accessibleEntries: [],
        nativePredicates: {},
        environment: [],
        projects: [],
        version: 7,
        volatile: false,
      };
      fs.writeFileSync(
        path.join(directory, workerName),
        JSON.stringify(worker),
        "utf8",
      );
      const workers = () =>
        fs
          .readdirSync(directory)
          .filter(
            (name) =>
              name.startsWith("graph-inputs.worker-") && name.endsWith(".json"),
          );

      assert.doesNotThrow(() => process.kill(process.pid, 0));
      fs.mkdirSync(lock);
      fs.writeFileSync(
        path.join(lock, "owner.json"),
        JSON.stringify({ pid: process.pid, token: "1".repeat(32) }),
        "utf8",
      );
      try {
        assert.match(fingerprint.prepareSnapshot(root), /^nonce:[a-f0-9]{32}$/);
        assert.equal(
          JSON.parse(fs.readFileSync(mainFile, "utf8")).id,
          identity,
        );
        assert.deepEqual(workers(), [workerName]);
        assert.deepEqual(
          JSON.parse(fs.readFileSync(path.join(lock, "owner.json"), "utf8")),
          { pid: process.pid, token: "1".repeat(32) },
        );
      } finally {
        fs.rmSync(lock, { force: true, recursive: true });
      }

      // An owner of another process table has a pid that is absent here, and
      // keeps its lock for a day (samchon/ttsc#2521).
      const foreignToken = "3".repeat(32);
      fs.mkdirSync(lock);
      fs.writeFileSync(
        path.join(lock, "owner.json"),
        JSON.stringify({
          owner: ProcessOwner.format({
            hostname: "elsewhere",
            pid: 0x7fffffff,
            scope: "another table",
          }),
          token: foreignToken,
        }),
        "utf8",
      );
      for (const [hours, held] of [
        [1, true],
        [48, false],
      ] as const) {
        const locked = new Date(Date.now() - hours * 3_600_000);
        fs.utimesSync(lock, locked, locked);
        assert.match(fingerprint.prepareSnapshot(root), /^nonce:[a-f0-9]{32}$/);
        assert.equal(fs.existsSync(lock), held, `${hours} hours old`);
        assert.deepEqual(workers(), [workerName]);
      }

      // A live pid may be a later process's, and a power loss can empty the
      // record. Neither can be asked, so their locks end at a day too, and the
      // election record starts a day of its own.
      const hoursOld = (file: string, hours: number) => {
        const time = new Date(Date.now() - hours * 3_600_000);
        fs.utimesSync(file, time, time);
      };
      for (const record of [
        JSON.stringify({ pid: process.pid, token: "5".repeat(32) }),
        "",
      ])
        for (const [hours, held] of [
          [23, true],
          [25, false],
        ] as const) {
          fs.rmSync(lock, { force: true, recursive: true });
          fs.mkdirSync(lock);
          fs.writeFileSync(path.join(lock, "owner.json"), record);
          hoursOld(lock, hours);
          const before = new Set(fs.readdirSync(directory));
          assert.match(
            fingerprint.prepareSnapshot(root),
            /^nonce:[a-f0-9]{32}$/,
          );
          const label = `${hours} hours with ${record || "no record"}`;
          assert.equal(fs.existsSync(lock), held, label);
          assert.deepEqual(workers(), [workerName], label);
          const stale = fs
            .readdirSync(directory)
            .filter((name) => !before.has(name));
          assert.equal(stale.length, held ? 0 : 1, label);
          for (const name of stale) {
            assert.match(name, /^\.snapshot-compaction-stale-/);
            assert.ok(
              Date.now() - fs.statSync(path.join(directory, name)).mtimeMs <
                3_600_000,
              label,
            );
          }
        }

      // What killed processes left under every other name, young and old.
      const parent = path.dirname(directory);
      const leftovers = (age: string) => [
        path.join(directory, `.snapshot-compaction-1-${age}`),
        path.join(directory, `.snapshot-compaction-released-${age}`),
        path.join(directory, `.snapshot-compaction-stale-${age}`),
        path.join(directory, `graph-inputs.json.${age}.tmp`),
        path.join(parent, `unhealthy-${age}.json.0.tmp`),
      ];
      const foreign = path.join(parent, "another-tool.tmp");
      for (const [age, hours] of [
        ["young", 23],
        ["old", 25],
      ] as const)
        for (const file of [
          ...leftovers(age),
          ...(age === "old" ? [foreign] : []),
        ]) {
          if (file.endsWith(".tmp")) fs.writeFileSync(file, "{");
          else {
            fs.mkdirSync(file);
            fs.writeFileSync(path.join(file, "owner.json"), "{}");
          }
          hoursOld(file, hours);
        }

      // No system gives out an id this large, so its process is gone.
      const dead = 0x7fffffff;
      assert.throws(
        () => process.kill(dead, 0),
        (error: unknown) =>
          error instanceof Error &&
          (error as NodeJS.ErrnoException).code === "ESRCH",
        "only a definitely absent native PID may be used as a dead owner",
      );
      const staleToken = "2".repeat(32);
      fs.mkdirSync(lock);
      fs.writeFileSync(
        path.join(lock, "owner.json"),
        JSON.stringify({ pid: dead, token: staleToken }),
        "utf8",
      );
      fs.writeFileSync(path.join(lock, `main-${staleToken}.json`), "{}");
      assert.match(fingerprint.prepareSnapshot(root), /^nonce:[a-f0-9]{32}$/);
      assert.equal(fs.existsSync(lock), false);
      assert.deepEqual(
        fs.readdirSync(
          path.join(directory, `.snapshot-compaction-stale-${staleToken}`),
        ),
        ["owner.json"],
        "the election record keeps no unpublished document",
      );
      assert.equal(JSON.parse(fs.readFileSync(mainFile, "utf8")).id, identity);
      assert.deepEqual(workers(), [workerName]);

      for (const file of [...leftovers("old"), ...leftovers("young")])
        assert.equal(
          fs.existsSync(file),
          true,
          `kept without the lock: ${file}`,
        );
      assert.match(fingerprint.prepareSnapshot(root), /^[a-f0-9]{32}$/);
      assert.deepEqual(
        [...leftovers("old"), ...leftovers("young"), foreign].filter((file) =>
          fs.existsSync(file),
        ),
        [...leftovers("young"), foreign],
        "a compaction removes what is a day old and nothing else",
      );
      const main = JSON.parse(fs.readFileSync(mainFile, "utf8"));
      assert.equal(main.id, identity);
      assert.deepEqual(main.files, [recorded]);
      assert.deepEqual(workers(), []);

      // An owner that slept through a day finds its lock taken. It neither
      // replaces the document its successor published nor removes a file.
      const successor = JSON.stringify({
        ...main,
        files: [recorded, `${recorded}.successor`],
      });
      const moments = [
        "before the document is written",
        "between the ownership check and the publication",
        "after the publication",
      ] as const;
      for (const [round, moment] of moments.entries()) {
        fs.writeFileSync(
          path.join(directory, workerName),
          JSON.stringify({ ...worker, files: [`${recorded}.${round}`] }),
        );
        let taken = 0;
        const take = () => {
          taken += 1;
          fs.renameSync(
            lock,
            path.join(directory, `.snapshot-compaction-stale-${round}`),
          );
          fs.mkdirSync(lock);
          fs.writeFileSync(
            path.join(lock, "owner.json"),
            JSON.stringify({
              owner: ProcessOwner.name(),
              token: "4".repeat(32),
            }),
          );
          fs.writeFileSync(mainFile, successor);
        };
        const run = fingerprint.prepareSnapshot(root, {
          mkdirSync: fs.mkdirSync,
          renameSync: (from: string, to: string) => {
            if (moment === moments[1] && to === mainFile) take();
            fs.renameSync(from, to);
            if (moment === moments[2] && to === mainFile) take();
          },
          rmSync: fs.rmSync,
          writeFileSync: (file: string, text: string, encoding: "utf8") => {
            if (moment === moments[0] && path.dirname(file) === lock) take();
            fs.writeFileSync(file, text, encoding);
          },
        });
        const label = `taken ${moment}`;
        assert.equal(taken, 1, label);
        assert.match(run, /^nonce:[a-f0-9]{32}$/, label);
        assert.equal(fs.readFileSync(mainFile, "utf8"), successor, label);
        assert.equal(
          workers().length,
          round + 1,
          `${label}: no file is removed`,
        );
        assert.deepEqual(
          fs.readdirSync(lock),
          ["owner.json"],
          `${label}: the successor keeps its lock and nothing else is in it`,
        );
        fs.rmSync(lock, { recursive: true });
      }
      // What the displaced owners merged is not lost either.
      assert.match(fingerprint.prepareSnapshot(root), /^[a-f0-9]{32}$/);
      assert.deepEqual(
        JSON.parse(fs.readFileSync(mainFile, "utf8")).files,
        [
          recorded,
          `${recorded}.0`,
          `${recorded}.1`,
          `${recorded}.2`,
          `${recorded}.successor`,
        ].sort(),
      );
      assert.deepEqual(workers(), []);
    } finally {
      fs.rmSync(root, { force: true, recursive: true });
    }
  };
