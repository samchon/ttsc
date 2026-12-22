/**
 * Run the synchronous topology on its owned thread. Keeping native probes,
 * listings and digests together preserves transaction and baseline semantics
 * while the launcher's resident process timers remain free to run (#1758).
 *
 * A thread started with options serves that one topology on its parent port. A
 * thread started without any serves every topology it is sent, each on the port
 * that came with its options (#2309).
 */
import { type MessagePort, parentPort, workerData } from "node:worker_threads";

import { serializeCompilerError } from "../../../internal/serializeCompilerError";
import type { WatchMembershipAnswer } from "./WatchMembershipAnswer";
import { WatchTopology } from "./WatchTopology";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";
import { serveWatchTopologyWorker } from "./serveWatchTopologyWorker";

const parent = parentPort!;
if (workerData) open(workerData as WatchTopologyWorkerProtocol.Options, parent);
else
  parent.on("message", (opening: WatchTopologyWorkerProtocol.Opening) => {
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
  });

/** Create one topology and serve it on its port. */
function open(
  options: WatchTopologyWorkerProtocol.Options,
  port: MessagePort,
): void {
  let membershipRevision = 0;
  // When the revision last moved. A build whose report still matches the
  // revision began after the launcher observed it, so after this time.
  let membershipRevisionSince = Date.now();
  const moveMembershipRevision = (): number => {
    membershipRevisionSince = Date.now();
    return ++membershipRevision;
  };
  // Membership questions the launcher has not answered yet.
  const questions = new Map<number, (answer: WatchMembershipAnswer) => void>();
  let questionSequence = 0;
  const send = (reply: WatchTopologyWorkerProtocol.Reply): void =>
    port.postMessage(reply);
  const topology = new WatchTopology(options, {
    onDebug: (text) => send({ event: "debug", text }),
    onError: (location, error) =>
      send({ event: "error", location, error: serializeCompilerError(error) }),
    onInputChange: (change) => {
      if (change.invalidate === true || change.kind === "config")
        moveMembershipRevision();
      send({ event: "input", change, membershipRevision });
    },
    onMembershipCandidates: (paths) =>
      new Promise((resolve) => {
        const question = ++questionSequence;
        questions.set(question, resolve);
        send({ event: "candidates", question, paths });
      }),
    onProjectInputWatchRoots: (roots) => send({ event: "roots", roots }),
    onProjectInputWatchUnavailable: (roots) =>
      send({ event: "unavailable", roots }),
    onRewrite: (change, changedAt) =>
      send({ event: "rewrite", change, changedAt }),
    onTopologyChange: () =>
      send({ event: "topology", membershipRevision: moveMembershipRevision() }),
  });

  serveWatchTopologyWorker(
    topology,
    port,
    () => ({
      revision: membershipRevision,
      since: membershipRevisionSince,
    }),
    (question, answer) => {
      questions.get(question)?.(answer);
      questions.delete(question);
    },
  );
}
