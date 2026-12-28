import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { ResidentTransformChannel } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformChannel";
import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { workerModuleUrl } from "../../../../../packages/ttsc/src/internal/workerModuleUrl";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorTransformServe } from "../../internal/authorTransformServe";

/**
 * Verifies that delivery order cannot revive a released lease or move a newer
 * lease to an older request's host (samchon/ttsc#3462).
 *
 * 1. Release an owner between posting and receiving its first call.
 * 2. Open two more requests for that owner and deliver the newer one first.
 * 3. Open the registry of a session where no socket can lie, then twice where one
 *    can: only the first of these stands.
 * 4. Move a local lease to another thread's registry, then release or disconnect.
 *
 * @evidence contracts/testing.md#behavioral-verification Real channels and a session pool answer calls. Idle retirement reveals which host each lease actually protects.
 * @evidence contracts/testing.md#independent-expectations The test orders messages and observes the lifetime of each independently authored process.
 * @evidence contracts/testing.md#distinguishing-cases A released request still receives an answer. A fresh owner request survives late delivery. Explicit release and an abrupt client exit independently end a foreign lease.
 * @evidence contracts/testing.md#execution-ownership Only worker threads and in-process hosts run. The absent directory of step 3 lies outside the unit's folder, whose path can be too long for a socket, and is only looked for. Finally blocks terminate workers, close ports and dispose the registry and pool.
 */
export async function test_resident_transform_lease_follows_dispatch_lifetime(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-transform-lease-");
  const registry = ResidentTransformServeHosts;
  const program = authorTransformServe(() => ({ reply: { status: 0 } }));
  const call = (key: string): ResidentTransformServeHosts.ICall => ({
    args: ["echo"],
    binary: path.join(root, "host"),
    binaryIdentity: "supplied",
    cwd: root,
    env: { KEY: key },
  });
  const owner = {};
  const lines: ReturnType<typeof ResidentTransformChannel.open>[] = [];
  const open = () => {
    const line = ResidentTransformChannel.open({ lease: owner }, program.start);
    lines.push(line);
    return async (key: string) => {
      const answer = once(line.end.port, "message");
      line.end.port.postMessage(call(key));
      assert.equal((await answer)[0]?.status, 0);
    };
  };
  registry.dispose();
  try {
    const delayed = open()("released");
    registry.release(owner);
    await delayed;
    registry.retireIdle();
    assert.equal(
      program.hosts[0]!.running,
      false,
      "released channel revived its lease",
    );

    const older = open();
    const newer = open();
    await newer("newer");
    await older("older");
    registry.retireIdle();
    assert.equal(program.hosts[1]!.running, true);
    assert.equal(program.hosts[2]!.running, false);
    registry.release(owner);
    registry.retireIdle();
    assert.equal(program.hosts[1]!.running, false);

    // A Windows pipe has no directory.
    if (process.platform !== "win32") {
      // The path is short: a long one would give the pool another directory.
      registry.openPool("/ttsc-absent-directory", program.start);
      while (process.env.TTSC_TRANSFORM_POOL !== undefined)
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
    registry.openPool(root, program.start);
    const { TTSC_TRANSFORM_POOL: pool, ...env } = process.env;
    assert.ok(pool);
    registry.openPool(root, program.start);
    assert.equal(process.env.TTSC_TRANSFORM_POOL, pool);
    for (const end of ["release", "disconnect"]) {
      const worker = new Worker(
        workerModuleUrl(
          fileURLToPath(
            new URL(
              "../../internal/resident-transform-pool-caller.ts",
              import.meta.url,
            ),
          ),
        ),
        { env, workerData: { call: call(end), pool } },
      );
      try {
        assert.deepEqual(await once(worker, "message"), [
          { local: false, status: 0 },
        ]);
        const host = program.hosts.at(-1)!;
        registry.retireIdle();
        assert.equal(host.running, true, "the answering pool holds the lease");
        if (end === "release") worker.postMessage(end);
        else await worker.terminate();
        // The transport reports the peer close asynchronously on both pipes
        // and Unix sockets. Retire at the first turn on which it has arrived.
        while (host.running) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          registry.retireIdle();
        }
      } finally {
        await worker.terminate();
      }
    }
  } finally {
    for (const line of lines) {
      line.end.port.close();
      line.close();
    }
    registry.dispose();
  }
}
