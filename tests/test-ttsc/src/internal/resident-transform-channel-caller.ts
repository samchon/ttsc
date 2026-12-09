/**
 * Worker entry that makes resident transform calls through a transferred
 * ResidentTransformChannel end, as a transform worker does, and posts the
 * answers back (`null` for a call answered `undefined`).
 */
import { parentPort, workerData } from "node:worker_threads";

import { ResidentTransformChannel } from "../../../../packages/ttsc/src/compiler/internal/ResidentTransformChannel";
import type { ResidentTransformServeHosts } from "../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";

const { calls, end } = workerData as {
  calls: ResidentTransformServeHosts.ICall[];
  end: ResidentTransformChannel.IEnd;
};
parentPort!.postMessage(
  calls.map((call) => ResidentTransformChannel.call(end, call) ?? null),
);
