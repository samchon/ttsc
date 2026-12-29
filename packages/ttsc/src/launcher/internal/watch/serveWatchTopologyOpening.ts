import { serializeCompilerError } from "../../../internal/serializeCompilerError";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";
import { openWatchTopology } from "./openWatchTopology";

/**
 * Dispatch one `WatchTopologyWorkerProtocol.Opening` message on a shared watch
 * topology worker thread: retiring closes `parent`, while opening failures are
 * reported on `opening.port` without disturbing sibling topologies.
 *
 * @evidence contracts/common.md#principled-implementation Isolates individual topology-open failures to the opening's own port so sibling topologies on the shared worker thread survive.
 * @evidence contracts/common.md#clear-and-simple-design Extracts pure message dispatch from `watchTopologyWorker`'s `worker_threads` bootstrap for direct unit testing.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Serializes real thrown errors via `serializeCompilerError` and closes `parent` only on explicit `retire`.
 * @evidence contracts/common.md#meaningful-documentation States retire handling and per-port failure isolation.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure message dispatch over port interfaces.
 * @evidence contracts/performance.md#efficient-algorithms Constant-time branch and single `open` call.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each opening attaches a distinct topology port.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Calls `parent.close()` on retire and retains no references.
 */
export function serveWatchTopologyOpening(
  opening: WatchTopologyWorkerProtocol.Opening,
  parent: { close(): void },
  open: typeof openWatchTopology = openWatchTopology,
): void {
  if ("retire" in opening) {
    parent.close();
    return;
  }
  const { options, port } = opening;
  try {
    open(options, port);
  } catch (error) {
    // The other topologies of the thread stay.
    port.postMessage({
      event: "failure",
      error: serializeCompilerError(error),
    } satisfies WatchTopologyWorkerProtocol.Reply);
  }
}
