/**
 * Run the synchronous topology on its owned thread. Keeping native probes,
 * listings and digests together preserves transaction and baseline semantics
 * while the launcher's resident process timers remain free to run (#1758).
 *
 * A thread started with options serves that one topology on its parent port. A
 * thread started without any serves every topology it is sent, each on the port
 * that came with its options (#2309).
 */
import { parentPort, workerData } from "node:worker_threads";

import { serializeCompilerError } from "../../../internal/serializeCompilerError";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";
import { openWatchTopology } from "./openWatchTopology";

const parent = parentPort!;
const { options: own } = workerData as {
  options?: WatchTopologyWorkerProtocol.Options;
};
if (own !== undefined) openWatchTopology(own, parent);
else
  parent.on("message", (opening: WatchTopologyWorkerProtocol.Opening) => {
    if ("retire" in opening) {
      parent.close();
      return;
    }
    const { options, port } = opening;
    try {
      openWatchTopology(options, port);
    } catch (error) {
      // The other topologies of the thread stay.
      port.postMessage({
        event: "failure",
        error: serializeCompilerError(error),
      } satisfies WatchTopologyWorkerProtocol.Reply);
    }
  });
