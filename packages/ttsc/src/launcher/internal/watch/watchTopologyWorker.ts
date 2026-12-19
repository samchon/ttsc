/**
 * Run the synchronous topology on its owned thread. Keeping native probes,
 * listings and digests together preserves transaction and baseline semantics
 * while the launcher's resident process timers remain free to run (#1758).
 */
import { parentPort, workerData } from "node:worker_threads";

import { serializeCompilerError } from "../../../internal/serializeCompilerError";
import type { WatchMembershipAnswer } from "./WatchMembershipAnswer";
import { WatchTopology } from "./WatchTopology";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";
import { serveWatchTopologyWorker } from "./serveWatchTopologyWorker";

const port = parentPort!;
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
const topology = new WatchTopology(
  workerData as WatchTopologyWorkerProtocol.Options,
  {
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
    onTopologyChange: () =>
      send({ event: "topology", membershipRevision: moveMembershipRevision() }),
  },
);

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
