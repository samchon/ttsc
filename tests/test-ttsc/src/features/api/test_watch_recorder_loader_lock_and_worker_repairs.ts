import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { projectInputSnapshotsEqual } from "../../../../../packages/ttsc/src/compiler/internal/build/projectInputSnapshotsEqual";
import { createTransformWorkerPool } from "../../../../../packages/ttsc/src/compiler/internal/transformProjectInWorker";
import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { RuntimeLoaderCapabilities } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeLoaderCapabilities";
import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { touchPluginCacheEntryInUse } from "../../../../../packages/ttsc/src/plugin/internal/source/touchPluginCacheEntryInUse";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies watch timer cancellation (`RT-03`), Windows `NODE_OPTIONS` case
 * handling and port cleanup (`RT-05`), `touchPluginCacheEntryInUse` symlink
 * rejection (`RT-07`), `LockHolder.watched` bounded eviction (`RT-08`), and
 * `createTransformWorkerPool.dispose` (`RT-10`).
 *
 * 1. `AsyncWatchTopology`: a project-input edit arriving outside a build cancels
 *    its own pending delayed project-input doubt timer without dropping a
 *    compiler-kind doubt for the same path.
 * 2. `RuntimeLoaderCapabilities.identity`: rejects lowercase `node_options` on
 *    `win32` that preloads foreign code, and `probeHookedCommonJsRequire`
 *    closes the `life` MessagePort when worker creation throws.
 * 3. `touchPluginCacheEntryInUse`: ignores symlinked `.last-used` markers when
 *    symlink creation is permitted, and avoids rewriting recent markers across
 *    50 repeated warm watch cycles.
 * 4. `LockHolder.ended`: bounds the internal `watched` map so polling >256
 *    distinct abandoned lock directories evicts the oldest entry cleanly.
 * 5. `createTransformWorkerPool`: `dispose()` terminates all parked idle workers
 *    so a subsequent `take()` allocates a fresh worker.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production AsyncWatchTopology, RuntimeLoaderCapabilities, touchPluginCacheEntryInUse, LockHolder and createTransformWorkerPool directly.
 * @evidence contracts/testing.md#independent-expectations Authored event sequences, lowercase win32 environment keys, symlinked marker targets, 272 lock directories and parked worker termination counts determine outcomes.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts project-kind vs compiler-kind doubts, win32 lowercase vs empty NODE_OPTIONS, regular vs symlinked markers, evicted vs active watched locks, and parked vs disposed workers.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit using injected timers, fake endpoints/workers and private temp directories; spawns no processes.
 */
export async function test_watch_recorder_loader_lock_and_worker_repairs(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-batch4-repairs-"),
  );
  const ledger = new TestFailureLedger();

  await ledger.rowAsync(
    "RT-03: AsyncWatchTopology cancels pending project doubt on outside-build edit",
    async () => {
      const worker = new EventEmitter();
      const endpoint = Object.assign(worker, {
        postMessage(request: WatchTopologyWorkerProtocol.Request): void {
          queueMicrotask(() => {
            worker.emit("message", { id: request.id, ok: true });
            if (request.method === "close") worker.emit("exit", 0);
          });
        },
        async terminate() {
          worker.emit("exit", 1);
        },
      });
      const requested: (WatchInputChange | "topology")[] = [];
      const timers = new Map<() => void, number>();
      const client = new AsyncWatchTopology(
        { cwd: root, files: [], tsconfig: path.join(root, "tsconfig.json") },
        {
          onError: (_location, error) => {
            throw error;
          },
          onFailure: (error) => {
            throw error;
          },
          onInputChange: (change) => requested.push(change),
          onRepeatedRewrite: async () => "unknown",
          onTopologyChange: () => requested.push("topology"),
        },
        () => endpoint,
        (run, delay) => {
          timers.set(run, delay);
          return () => void timers.delete(run);
        },
      );
      try {
        const projectFile = path.join(root, "data.json");
        const projectChange: WatchInputChange = {
          kind: "project",
          path: projectFile,
        };
        const compilerChange: WatchInputChange = {
          kind: "compiler",
          path: projectFile,
        };
        // Build 1: project input changes during build (recorded in rewrites).
        client.beginBuild();
        worker.emit("message", {
          change: projectChange,
          changedAt: Number.MAX_SAFE_INTEGER,
          event: "input",
          membershipRevision: client.membershipRevision,
        } satisfies WatchTopologyWorkerProtocol.Reply);
        client.endBuild();
        // Build 2: repeating project input edit schedules a delayed doubt timer.
        client.beginBuild();
        worker.emit("message", {
          change: projectChange,
          changedAt: Number.MAX_SAFE_INTEGER,
          event: "input",
          membershipRevision: client.membershipRevision,
        } satisfies WatchTopologyWorkerProtocol.Reply);
        // Also arm a compiler-kind doubt for the exact same path.
        worker.emit("message", {
          change: compilerChange,
          changedAt: Number.MAX_SAFE_INTEGER,
          event: "rewrite",
        } satisfies WatchTopologyWorkerProtocol.Reply);
        worker.emit("message", {
          change: compilerChange,
          changedAt: Number.MAX_SAFE_INTEGER,
          event: "rewrite",
        } satisfies WatchTopologyWorkerProtocol.Reply);
        await client.whenIdle();
        assert.equal(
          timers.size,
          2,
          "expected both project doubt and compiler doubt timers to be armed",
        );
        client.endBuild();
        requested.length = 0;

        // Outside-build edit to the project input must fire immediately AND
        // cancel the project-kind doubt timer while leaving the compiler-kind
        // doubt timer untouched.
        worker.emit("message", {
          change: projectChange,
          event: "input",
          membershipRevision: client.membershipRevision,
        } satisfies WatchTopologyWorkerProtocol.Reply);
        assert.deepEqual(requested, [projectChange]);
        assert.equal(
          timers.size,
          1,
          "outside-build project edit must cancel its own delayed project doubt while keeping compiler doubt",
        );
      } finally {
        await client.close();
      }
    },
  );

  await ledger.rowAsync(
    "RT-05: RuntimeLoaderCapabilities rejects win32 lowercase node_options and closes life port on start throw",
    async () => {
      assert.throws(
        () =>
          RuntimeLoaderCapabilities.identity({
            arch: process.arch,
            env: { node_options: "-r ./foreign-hook.cjs" },
            execArgv: [],
            execPath: process.execPath,
            platform: "win32",
            versions: process.versions,
          }),
        /ttsx: a preload can change how modules load/,
      );

      let lifeClosed: Promise<void> | undefined;
      const answer = RuntimeLoaderCapabilities.probeHookedCommonJsRequire(
        (_script, options) => {
          const port = options.transferList?.[0] as
            | { once: (e: string, fn: () => void) => void }
            | undefined;
          assert.ok(port !== undefined);
          lifeClosed = new Promise<void>((resolve) =>
            port.once("close", resolve),
          );
          throw new Error("worker construction refused");
        },
      );
      assert.equal(answer, undefined);
      assert.ok(lifeClosed !== undefined);
      await lifeClosed;
    },
  );

  ledger.row(
    "RT-07: touchPluginCacheEntryInUse ignores symlink markers and stays quiet on warm cycles",
    () => {
      const targetDir = path.join(root, "symlink-target");
      const entryDir = path.join(root, "symlink-entry");
      fs.mkdirSync(targetDir, { recursive: true });
      fs.mkdirSync(entryDir, { recursive: true });
      const externalTarget = path.join(targetDir, "outside.txt");
      const stale = "1000\n";
      fs.writeFileSync(externalTarget, stale, "utf8");
      const markerLink = path.join(entryDir, ".last-used");
      let linked = false;
      try {
        fs.symlinkSync(externalTarget, markerLink);
        linked = true;
      } catch {
        // Unprivileged Windows without Developer Mode cannot create file symlinks.
      }
      if (linked) {
        touchPluginCacheEntryInUse(path.join(entryDir, "plugin"));
        assert.equal(
          fs.readFileSync(externalTarget, "utf8"),
          stale,
          "symlinked .last-used must not touch target",
        );
        assert.equal(
          fs.lstatSync(markerLink).isSymbolicLink(),
          true,
          "symlinked .last-used must not be replaced",
        );
      }

      // Warm-cycle check: 50 consecutive calls within the due interval keep the
      // exact initial record untouched.
      const warmDir = path.join(root, "warm-entry");
      fs.mkdirSync(warmDir, { recursive: true });
      const warmRecord = path.join(warmDir, ".last-used");
      const initial = `${Date.now()}\n`;
      fs.writeFileSync(warmRecord, initial, "utf8");
      const binary = path.join(warmDir, "plugin");
      for (let i = 0; i < 50; ++i) touchPluginCacheEntryInUse(binary);
      assert.equal(fs.readFileSync(warmRecord, "utf8"), initial);
    },
  );

  ledger.row("RT-08: LockHolder.watched bounds abandoned wait entries", () => {
    const lockFiles = {
      ...fs,
      closeSync: () => undefined,
      openSync: () => {
        throw Object.assign(new Error("busy"), { code: "EAGAIN" });
      },
      statSync: (() => ({
        mtimeMs: 1000,
        size: 10,
      })) as unknown as typeof fs.statSync,
      writeSync: () => 0,
    };
    const oldest = path.join(root, "lock-0");
    const firstResult = LockHolder.ended({
      files: lockFiles,
      generation: "g0",
      lockDir: oldest,
      now: 1_000,
      silence: { alsoLocal: true, ms: 5_000 },
      traces: [],
    });
    assert.equal(firstResult, undefined);
    // Advance silentMs on oldest to 4_000ms (just shy of 5_000ms limit).
    const almostExpired = LockHolder.ended({
      files: lockFiles,
      generation: "g0",
      lockDir: oldest,
      now: 5_000,
      silence: { alsoLocal: true, ms: 5_000 },
      traces: [],
    });
    assert.equal(almostExpired, undefined);

    // Poll 260 distinct abandoned lock directories to push `oldest` past the
    // 256-entry cap.
    for (let i = 1; i <= 260; ++i) {
      LockHolder.ended({
        files: lockFiles,
        generation: `g${i}`,
        lockDir: path.join(root, `lock-${i}`),
        now: 5_000 + i,
        silence: { alsoLocal: true, ms: 5_000 },
        traces: [],
      });
    }

    // If `oldest` was evicted, re-polling it at now=7_000 starts a fresh
    // watch with silentMs=0 (returns undefined instead of expiring).
    const afterEviction = LockHolder.ended({
      files: lockFiles,
      generation: "g0",
      lockDir: oldest,
      now: 7_000,
      silence: { alsoLocal: true, ms: 5_000 },
      traces: [],
    });
    assert.equal(
      afterEviction,
      undefined,
      "oldest abandoned lock should have been evicted from LockHolder.watched",
    );
  });

  ledger.row(
    "RT-10: createTransformWorkerPool.dispose terminates all parked workers",
    () => {
      let created = 0;
      const terminated: number[] = [];
      const makeWorker = () => {
        const id = ++created;
        const emitter = new EventEmitter();
        return Object.assign(emitter, {
          unref: () => undefined,
          terminate: async () => {
            terminated.push(id);
            return 0;
          },
        });
      };
      const pool = createTransformWorkerPool(4, makeWorker as never) as {
        park: (worker: never) => void;
        take: () => unknown;
        dispose?: () => void;
      };
      const w1 = pool.take();
      const w2 = pool.take();
      pool.park(w1 as never);
      pool.park(w2 as never);
      assert.equal(
        typeof pool.dispose,
        "function",
        "pool must expose dispose()",
      );
      pool.dispose!();
      assert.deepEqual(terminated.sort(), [1, 2]);
      const w3 = pool.take();
      assert.notEqual(w3, w1);
      assert.equal(w3 !== w2, true);
      assert.equal(created, 3);
    },
  );

  ledger.row(
    "RT-07: projectInputSnapshotsEqual compares canonical and declared snapshots structurally",
    () => {
      const a = {
        root: "/p",
        files: ["/p/a.ts"],
        globs: ["/p/**/*.json"],
        reloadDirectories: ["/p/cfg"],
        reloadFiles: ["/p/cfg.json"],
        reloadDirectoryEntries: { "/p/cfg": ["a.json", "b.json"] },
        declared: {
          files: ["/link/a.ts"],
          globs: ["/link/**/*.json"],
        },
      };
      const b = {
        ...a,
        reloadDirectoryEntries: { "/p/cfg": ["a.json", "b.json"] },
        declared: {
          files: ["/other-link/a.ts"],
          globs: ["/link/**/*.json"],
        },
      };
      assert.equal(projectInputSnapshotsEqual(a, b, false), true);
      assert.equal(projectInputSnapshotsEqual(a, b, true), false);
      assert.equal(
        projectInputSnapshotsEqual(
          a,
          { ...a, reloadDirectoryEntries: { "/p/cfg": ["a.json"] } },
          false,
        ),
        false,
      );
      assert.equal(projectInputSnapshotsEqual(a, undefined, true), false);
    },
  );

  ledger.throwIfFailed("Batch 4 repair regressions failed");
}
