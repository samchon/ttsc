import type { MessagePort } from "node:worker_threads";

import type { ResidentCheckLookups } from "../../../compiler/internal/ResidentCheckLookups";
import { serializeCompilerError } from "../../../internal/serializeCompilerError";
import type { WatchMembershipAnswer } from "./WatchMembershipAnswer";
import { WatchTopology } from "./WatchTopology";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";
import { serveWatchTopologyWorker } from "./serveWatchTopologyWorker";

/**
 * Create one watch topology and serve it on its port.
 *
 * The membership revision moves with every change that can move the Program's
 * files, and each such message carries it, so a build's report is applied only
 * when nothing moved since that build began.
 *
 * Send the first edit immediately to start the launcher's delay. Group only
 * subsequent consecutive named compiler edits in the same synchronous loop.
 * Every other event ends the group before it crosses the port (#3304).
 *
 * @param options What to watch.
 * @param port The launcher's end is `AsyncWatchTopology`.
 * @param create Create the topology; the default hears the native filesystem,
 *   and edits as early as the system can tell them.
 * @evidence contracts/common.md#principled-implementation The revision moves before the message that announces the change is sent, so no report can match a revision that is already behind.
 * @evidence contracts/common.md#clear-and-simple-design The callbacks translate to messages here and the operations are served by `serveWatchTopologyWorker`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every callback of the topology reaches the launcher; none is dropped or decided here.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the revision protects.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Messages cross a Node port; the topology owns native paths.
 * @evidence contracts/performance.md#efficient-algorithms A run of ordinary edits takes at most two messages and one pass over its paths. Other callbacks each take one message.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The topology keeps its own observations.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One group holds paths until the next different callback or the synchronous loop's finally block. Each unanswered question stays until its answer.
 */
export function openWatchTopology(
  options: WatchTopologyWorkerProtocol.Options,
  port: MessagePort,
  create: (
    options: WatchTopologyWorkerProtocol.Options,
    callbacks: ConstructorParameters<typeof WatchTopology>[1],
  ) => WatchTopology = (selected, callbacks) => {
    const topology = new WatchTopology(selected, callbacks);
    topology.hearEditsEarly();
    return topology;
  },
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
  // What the launcher's hosts left unresolved, asked and not answered yet.
  const lookups = new Map<
    number,
    (answer: ResidentCheckLookups | undefined) => void
  >();
  let questionSequence = 0;
  let grouping = false;
  let edits:
    | Extract<WatchTopologyWorkerProtocol.Reply, { event: "edits" }>
    | undefined;
  const flush = (): void => {
    const group = edits;
    edits = undefined;
    if (group?.paths.length) port.postMessage(group);
  };
  const finish = (): void => {
    grouping = false;
    flush();
  };
  const send = (reply: WatchTopologyWorkerProtocol.Reply): void => {
    flush();
    port.postMessage(reply);
  };
  const topology = create(options, {
    beginNotificationBatch: () => {
      grouping = true;
      return finish;
    },
    onDebug: (text) => send({ event: "debug", text }),
    onError: (location, error, reload) =>
      send({
        event: "error",
        location,
        error: serializeCompilerError(error),
        reload,
      }),
    onInputChange: (change, changedAt, seenAt) => {
      if (
        grouping &&
        change.kind === "compiler" &&
        change.invalidate === undefined &&
        change.path !== undefined
      ) {
        if (edits?.membershipRevision !== membershipRevision) {
          send({ event: "input", change, membershipRevision });
          edits = { event: "edits", paths: [], membershipRevision };
        } else edits.paths.push(change.path);
        return;
      }
      if (change.invalidate === true || change.kind === "config")
        moveMembershipRevision();
      send({
        event: "input",
        change,
        membershipRevision,
        ...(changedAt === undefined ? {} : { changedAt }),
        ...(seenAt === undefined ? {} : { seenAt }),
      });
    },
    onMembershipCandidates: (paths) =>
      new Promise((resolve) => {
        const question = ++questionSequence;
        questions.set(question, resolve);
        send({ event: "candidates", question, paths });
      }),
    onUnresolvedLookups: () =>
      new Promise((resolve) => {
        const question = ++questionSequence;
        lookups.set(question, resolve);
        send({ event: "lookups", question });
      }),
    // The topology gathers and sorts the roots only for a listener (#3119).
    onProjectInputWatchRoots: options.reportRoots
      ? (roots) => send({ event: "roots", roots })
      : undefined,
    onProjectInputWatchUnavailable: (roots) =>
      send({ event: "unavailable", roots }),
    onRewrite: (change, changedAt, seenAt) =>
      send({
        event: "rewrite",
        change,
        changedAt,
        ...(seenAt === undefined ? {} : { seenAt }),
      }),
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
    (question, answer) => {
      lookups.get(question)?.(answer);
      lookups.delete(question);
    },
  );
}
