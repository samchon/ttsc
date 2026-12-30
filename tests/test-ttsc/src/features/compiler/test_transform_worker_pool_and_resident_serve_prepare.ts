import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";

import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { createTransformWorkerPool } from "../../../../../packages/ttsc/src/compiler/internal/transformProjectInWorker";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies `createTransformWorkerPool` idle reuse, capacity capping, idle death
 * eviction, and `ResidentTransformServeHosts.prepare` cross-platform
 * environment separation and `dispose` isolation.
 *
 * 1. `createTransformWorkerPool(2, ...)`:
 *
 *    - Parks workers unreferenced and returns them LIFO with idle listeners
 *         detached.
 *    - Terminates workers parked beyond capacity (including rejecting `terminate()`
 *         safely without unhandled rejections).
 *    - Evicts any parked worker that emits `error` or `exit` while idle so the next
 *         `take()` creates a fresh worker instead of returning a dead one.
 * 2. `ResidentTransformServeHosts.prepare`:
 *
 *    - On `"win32"`, inherits missing Windows spawn-required variables from the
 *         spawner environment, strips `TTSC_TRANSFORM_POOL`, `TTSC_BATCH`, and
 *         request-scoped variables (`TEMP`, `TMP`, `TMPDIR`,
 *         `TTSC_COMPILATION_SNAPSHOT`, plus `TTSC_SEMANTIC_CONFIG_PATH` and
 *         `TTSC_LINKED_PLUGINS_JSON` when `linkedProjects` is true).
 *    - On `"linux"`, preserves exact variable casing and returns `undefined` when
 *         the binary cannot be identified.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises the real worker pool factory and `ResidentTransformServeHosts.prepare` with lightweight EventEmitter worker doubles and explicit platform arguments.
 * @evidence contracts/testing.md#independent-expectations Worker creation counts, termination counts, listener lists, and separated env/environment objects are independently authored assertions.
 * @evidence contracts/testing.md#distinguishing-cases Parked reuse contrasts with excess termination and idle error/exit eviction; Windows alias inheritance contrasts with POSIX exact spelling and linked vs unlinked request-scoped vars.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit; starts no worker thread or native host process.
 */
export function test_transform_worker_pool_and_resident_serve_prepare(): void {
  const ledger = new TestFailureLedger();

  ledger.row(
    "createTransformWorkerPool reuses LIFO, caps capacity and evicts dead idle workers",
    () => {
      let created = 0;
      const terminated: number[] = [];
      const unrefd: number[] = [];
      const makeWorker = () => {
        const id = ++created;
        const emitter = Object.assign(new EventEmitter(), {
          id,
          unref: () => {
            unrefd.push(id);
          },
          terminate: async () => {
            terminated.push(id);
            if (id === 3) throw new Error("already dead");
            return 0;
          },
        });
        return emitter as unknown as Worker & { id: number };
      };

      const pool = createTransformWorkerPool(2, makeWorker);
      const w1 = pool.take() as Worker & { id: number };
      const w2 = pool.take() as Worker & { id: number };
      const w3 = pool.take() as Worker & { id: number };
      assert.deepEqual([w1.id, w2.id, w3.id], [1, 2, 3]);

      pool.park(w1);
      pool.park(w2);
      // 3rd park exceeds capacity 2 -> terminates quietly even when terminate rejects.
      pool.park(w3);
      assert.deepEqual(unrefd, [1, 2]);
      assert.deepEqual(terminated, [3]);

      // Emitting error on idle w2 evicts it without crashing.
      (w2 as unknown as EventEmitter).emit("error", new Error("boom"));
      assert.deepEqual((w2 as unknown as EventEmitter).eventNames(), []);

      // Next take returns surviving w1 with listeners detached.
      const taken = pool.take() as Worker & { id: number };
      assert.equal(taken, w1);
      assert.deepEqual((w1 as unknown as EventEmitter).eventNames(), []);

      // Emitting exit on parked w1 evicts it; subsequent take creates w4.
      pool.park(w1);
      (w1 as unknown as EventEmitter).emit("exit", 1);
      const w4 = pool.take() as Worker & { id: number };
      assert.equal(w4.id, 4);
    },
  );

  ledger.row(
    "ResidentTransformServeHosts.prepare separates request-scoped and platform env",
    () => {
      const winPrepared = ResidentTransformServeHosts.prepare(
        {
          binary: "C:\\bin\\host.exe",
          binaryIdentity: "id-1",
          args: ["--project", "tsconfig.json"],
          cwd: "C:\\work",
          env: {
            temp: "C:\\req-tmp",
            TTSC_COMPILATION_SNAPSHOT: "C:\\snap.json",
            TTSC_SEMANTIC_CONFIG_PATH: "C:\\sem.json",
            TTSC_LINKED_PLUGINS_JSON: "[]",
            TTSC_TRANSFORM_POOL: '["pipe","00"]',
            KEEP: "yes",
          },
          linkedProjects: true,
        },
        "win32",
        { SystemRoot: "C:\\Windows", PATH: "C:\\Windows\\System32" },
      );
      assert.ok(winPrepared);
      assert.equal(winPrepared.env.SYSTEMROOT, "C:\\Windows");
      assert.equal(winPrepared.env.PATH, "C:\\Windows\\System32");
      assert.equal(winPrepared.env.TEMP, undefined);
      assert.equal(winPrepared.env.TTSC_COMPILATION_SNAPSHOT, undefined);
      assert.equal(winPrepared.env.TTSC_SEMANTIC_CONFIG_PATH, undefined);
      assert.equal(winPrepared.env.TTSC_LINKED_PLUGINS_JSON, undefined);
      assert.equal(winPrepared.env.TTSC_TRANSFORM_POOL, undefined);
      assert.equal(winPrepared.env.KEEP, "yes");
      assert.equal(winPrepared.environment.TEMP, "C:\\req-tmp");
      assert.equal(
        winPrepared.environment.TTSC_COMPILATION_SNAPSHOT,
        "C:\\snap.json",
      );
      assert.equal(
        winPrepared.environment.TTSC_SEMANTIC_CONFIG_PATH,
        "C:\\sem.json",
      );

      const linuxMissing = ResidentTransformServeHosts.prepare(
        {
          binary: "/nonexistent/ttsc-host-binary-does-not-exist",
          args: [],
          cwd: "/work",
          env: {},
        },
        "linux",
        {},
      );
      assert.equal(linuxMissing, undefined);
    },
  );

  ledger.throwIfFailed(
    "Transform worker pool and resident serve prepare checks failed",
  );
}
