import type { MessagePort } from "node:worker_threads";

import type { ResidentCheckLookups } from "../../../compiler/internal/ResidentCheckLookups";
import { serializeCompilerError } from "../../../internal/serializeCompilerError";
import type { WatchMembershipAnswer } from "./WatchMembershipAnswer";
import type { WatchTopology } from "./WatchTopology";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";

/**
 * Serve ordered topology operations until close joins all outstanding answers.
 *
 * A flush yields once to deliver queued notifications before a build (#3261).
 *
 * Mutation runs synchronously when its message arrives. An idle barrier yields
 * so a later close can stop continuous native events; closing then waits for
 * those earlier barriers to answer before closing the callback channel. The
 * revision reader observes notifications sent even while the launcher is still
 * processing an older build, and the time it last moved, which a matching
 * report carries as a bound on its build's reads, beside the later time that
 * build itself began. The launcher's answer to a question arrives as an
 * operation too, so it keeps its order among the publications around it. The
 * last reported list is kept here, so a build that moved no member sends none.
 *
 * @evidence contracts/common.md#principled-implementation FIFO requests invoke actual core operations in order. An expected membership revision must match the worker's notifications before a build can publish. Close releases subscriptions before outstanding idle barriers finish and the reply port retires.
 * @evidence contracts/common.md#clear-and-simple-design One dispatcher owns operation correlation and answer lifetime; core callbacks and filesystem decisions remain separate.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The supplied core is the production owner, and serialization retains actual operation failures without fabricating completion.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains ordered mutation, yielding idle barriers and close ordering.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation MessagePort supplies portable FIFO transport; the core owns native work.
 * @evidence contracts/performance.md#efficient-algorithms Message cloning scales with payload size. Each transferred list is frozen once. A reuse marker forwards the saved reference. Shutdown visits outstanding promises once.
 * @evidence contracts/performance.md#reuse-equivalent-work A matching revision admits a build's report with the revision's start as a bound on its reads. Only the core can tell whether that frozen list still describes its applied membership.
 * @evidence contracts/performance.md#bound-retention-and-release-resources In-flight answers occupy an uncapped set and leave it on completion. One reported list survives until replacement, withdrawal or disconnect. Close releases the port after all accepted answers settle and the caller owns worker termination on failure.
 */
export function serveWatchTopologyWorker(
  topology: WatchTopology,
  port: MessagePort,
  readMembershipRevision: () => { revision: number; since: number },
  answerCandidates: (question: number, answer: WatchMembershipAnswer) => void,
  answerLookups: (
    question: number,
    answer: ResidentCheckLookups | undefined,
  ) => void,
): void {
  const active = new Set<Promise<void>>();
  let closing = false;
  let disconnected = false;
  let reported: readonly string[] | undefined;
  port.once("close", () => {
    disconnected = true;
    reported = undefined;
    if (closing) return;
    // Terminating a shared endpoint closes only its port. Its siblings
    // still need the thread, so release this topology here (#3124).
    closing = true;
    try {
      topology.close();
    } catch (error) {
      // No client remains to receive a failed close reply.
      process.emitWarning(error instanceof Error ? error : String(error));
    }
  });
  port.on("message", (request: WatchTopologyWorkerProtocol.Request) => {
    // Kept even if a newer notification supersedes the report: the launcher
    // does not send the same list again.
    if (request.method === "refresh") {
      if (request.programFiles === "withdrawn") reported = undefined;
      else if (typeof request.programFiles === "object")
        // The port cloned this list. Its identity can now stand for the same
        // ordered spellings on every reuse, including after a discard (#3529).
        reported = Object.freeze(request.programFiles);
    }
    const answering = (
      closing
        ? Promise.reject(new Error("ttsc: watch topology is closing"))
        : execute(
            topology,
            request,
            reported,
            readMembershipRevision,
            answerCandidates,
            answerLookups,
          )
    ).then(
      (compared) => {
        if (disconnected) return;
        // Asked now, after every error posted before this answer.
        const covered = request.method === "refresh" && topology.covered;
        port.postMessage({
          id: request.id,
          ok: true,
          ...(covered ? { covered } : {}),
          ...(compared === undefined ? {} : { compared }),
        });
      },
      (error: unknown) => {
        if (disconnected) return;
        port.postMessage({
          id: request.id,
          ok: false,
          error: serializeCompilerError(error),
        });
      },
    );
    active.add(answering);
    if (request.method === "close") closing = true;
    void answering.then(() => {
      active.delete(answering);
      if (request.method === "close")
        void Promise.allSettled([...active]).then(() => port.close());
    });
  });
}

/**
 * Dispatch one operation. Only the two delivery barriers yield.
 *
 * @returns The answer of a comparison that was asked for.
 */
async function execute(
  topology: WatchTopology,
  request: WatchTopologyWorkerProtocol.Request,
  reported: readonly string[] | undefined,
  readMembershipRevision: () => { revision: number; since: number },
  answerCandidates: (question: number, answer: WatchMembershipAnswer) => void,
  answerLookups: (
    question: number,
    answer: ResidentCheckLookups | undefined,
  ) => void,
): Promise<boolean | undefined> {
  switch (request.method) {
    case "refresh": {
      // The revision guards a build's report; a listing reads the current
      // state and applies whatever the revision. A build whose report matches
      // the revision began after the revision last moved.
      const current = readMembershipRevision();
      const programFiles =
        request.programFiles === undefined ? undefined : reported;
      if (
        programFiles === undefined ||
        request.expectedMembershipRevision === undefined
      )
        topology.refresh(request.notify, programFiles, request.mode);
      else if (request.expectedMembershipRevision === current.revision)
        topology.refresh(
          request.notify,
          programFiles,
          request.mode,
          current.since,
          request.startedAt,
        );
      break;
    }
    case "setExtraInputs":
      topology.setExtraInputs(
        request.inputs,
        request.identities,
        request.workspace,
        request.repairedWorkspaceAnchors,
      );
      break;
    case "setDescriptorInputs":
      topology.setDescriptorInputs(request.inputs, request.since);
      break;
    case "setProjectInputs":
      topology.setProjectInputs(request.inputs);
      break;
    case "followUnresolvedImports":
      topology.followUnresolvedImports(request.imports);
      break;
    case "answerCandidates":
      answerCandidates(request.question, request.answer);
      break;
    case "answerLookups":
      answerLookups(request.question, request.answer);
      break;
    case "flushNotifications":
      // Run after decisions already queued by deferNotification. Waiting for
      // idle here could starve the build during continuous edits (#3261).
      await new Promise<void>((resolve) => setImmediate(resolve));
      return request.compare === true ? topology.compareInputs() : undefined;
    case "whenIdle":
      await topology.whenIdle();
      break;
    case "close":
      topology.close();
      break;
  }
  return undefined;
}
