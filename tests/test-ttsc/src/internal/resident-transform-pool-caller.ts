import { parentPort, workerData } from "node:worker_threads";

import { ResidentTransformServeHosts } from "../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { authorTransformServe } from "./authorTransformServe";

// Keep the worker alive after a release so the pool has to observe the end
// of the lease separately from the worker's exit.
const owner = {};
parentPort!.on("message", () => ResidentTransformServeHosts.release(owner));
void moveToPool();

async function moveToPool(): Promise<void> {
  const { call, pool } = workerData as {
    call: ResidentTransformServeHosts.ICall;
    pool: string;
  };
  // Start the same invocation here first. A lease accidentally left on the
  // client's registry would keep this local host alive after the move.
  const local = authorTransformServe(() => ({ reply: { status: 1 } }));
  await ResidentTransformServeHosts.run(call, local.start, undefined, owner);
  const answer = await ResidentTransformServeHosts.run(
    call,
    local.start,
    pool,
    owner,
  );
  ResidentTransformServeHosts.retireIdle();
  parentPort!.postMessage({
    local: local.hosts[0]!.running,
    status: answer?.status,
  });
}
