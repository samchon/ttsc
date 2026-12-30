import type { MessagePort } from "node:worker_threads";

import type { ResidentCheckLookups } from "../../../compiler/internal/ResidentCheckLookups";
import type { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";
import type { ITtscCompilerTransformation } from "../../../structures/ITtscCompilerTransformation";
import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";
import type { WatchInputChange } from "./WatchInputChange";
import type { WatchMembershipAnswer } from "./WatchMembershipAnswer";
import type { WatchTopology } from "./WatchTopology";

/**
 * Cloned requests and ordered notifications of one watch topology worker.
 *
 * @evidence contracts/common.md#principled-implementation Discriminated messages preserve operation arguments and separate callbacks from request completion; bigint reference maps retain the record store's separability evidence through structured cloning.
 * @evidence contracts/common.md#clear-and-simple-design One internal protocol serves the facade and its worker without transferring callback functions.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Messages carry actual topology operations and observations rather than predicted decisions.
 * @evidence contracts/common.md#meaningful-documentation Members identify correlation, callback ordering, build report freshness and the cloneable option boundary.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The types describe structured messages; execution owns native paths and workers.
 * @evidenceExclude contracts/performance.md#efficient-algorithms These types execute no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The protocol grants no result reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The types acquire no resources; the facade owns in-flight messages.
 */
export namespace WatchTopologyWorkerProtocol {
  /**
   * The core's selected data options and the client's subscription to sorted
   * root reports cross the worker boundary.
   *
   * @evidence contracts/common.md#principled-implementation Deriving the data type from the core constructor keeps option meaning with its owner.
   * @evidence contracts/common.md#clear-and-simple-design One alias serves both ends of the worker's startup payload.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The facade explicitly selects these fields without transferring invocation callbacks.
   * @evidence contracts/common.md#meaningful-documentation Prose identifies the cloneable startup boundary.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This alias executes no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The alias chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type grants no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type acquires no resource; the facade owns startup cloning.
   */
  export type Options = ConstructorParameters<typeof WatchTopology>[0] & {
    reportRoots?: boolean;
  };

  /**
   * Callback implementations remain on the launcher thread.
   *
   * @evidence contracts/common.md#principled-implementation Core callbacks retain their meanings; actual worker error or unexpected exit invokes separate terminal notification because authority was lost, requiring the launcher to retire its session.
   * @evidence contracts/common.md#clear-and-simple-design One structural intersection adds a dedicated terminal callback beside recoverable subscription events.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Callbacks report actual observations and authority loss without continuing to claim coverage after thread death.
   * @evidence contracts/common.md#meaningful-documentation Prose identifies launcher-thread callbacks and the receiving owner's required retirement after terminal loss.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation These signatures perform no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Callback signatures choose no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callback declarations grant no event reuse; terminal failure belongs to one lifecycle.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Signatures acquire no resources; callback implementations own session retention and cleanup.
   */
  export type Callbacks = Omit<
    ConstructorParameters<typeof WatchTopology>[1],
    "beginNotificationBatch"
  > & {
    /**
     * A refresh left every wanted watch standing, so the losses told before it
     * are over. What they missed stays unheard (samchon/ttsc#3642).
     */
    onCovered?(): void;
    /**
     * Whether a loss told before still stands. Each delivery before a batch
     * then compares every input, and `onCompared` receives the answer
     * (samchon/ttsc#3905).
     */
    mayMissChanges?(): boolean;
    /** Every change was announced if the comparison reached every input. */
    onCompared?(reached: boolean): void;
    /** Terminal thread loss requires the launcher to retire its watch session. */
    onFailure(error: unknown): void;
    /**
     * A source was written again with its former bytes during two builds in a
     * row. Tells whether the last one read it as it is now. Without an answer
     * nobody knows.
     */
    onRepeatedRewrite?(file: string): Promise<WatchMembershipAnswer>;
  };

  /**
   * An operation carries the data the worker needs to dispatch it.
   *
   * @evidence contracts/common.md#principled-implementation Discriminated method names pair each actual operation with its required payload.
   * @evidence contracts/common.md#clear-and-simple-design One union describes the core's transport operations.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publications retain complete input snapshots and source proof stores without filtering.
   * @evidence contracts/common.md#meaningful-documentation Prose identifies argument ownership and discriminated payloads.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The union executes no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The payload grants no result reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Transport and core owners retain cloned payloads rather than this type.
   */
  export type Operation =
    | {
        method: "refresh";
        notify: boolean;
        /** Replace, reuse or release the last report. Omission only lists. */
        programFiles?: readonly string[] | "unchanged" | "withdrawn";
        /** Admit this build's report only while the worker revision holds. */
        expectedMembershipRevision?: number;
        /** When the build that reported `programFiles` began (#2305). */
        startedAt?: number;
        /**
         * `reportFollows`: a reporting build starts after this refresh, whose
         * report answers a root project nothing listed yet (#2016).
         * `reportFailed`: the build after it threw, so it lists only while
         * something waits for a report.
         */
        mode?: "reportFailed" | "reportFollows";
      }
    | {
        method: "setExtraInputs";
        inputs: readonly string[];
        identities?: PluginContentIdentities.Store;
        workspace?: ITtscCompilerTransformation.ISuccess["workspaceInputs"];
        repairedWorkspaceAnchors?: readonly string[];
      }
    | {
        /** What decided the plugin descriptors of the last load. */
        method: "setDescriptorInputs";
        inputs: readonly string[];
        /** When that load began, before it read them. */
        since: number;
      }
    | { method: "setProjectInputs"; inputs: ITtscProjectInputSnapshot }
    /** What the last build left unresolved, as `unresolvedImportsOf` tells it. */
    | { method: "followUnresolvedImports"; imports: string }
    | {
        /** The launcher's answer to one `candidates` event. */
        method: "answerCandidates";
        question: number;
        answer: WatchMembershipAnswer;
      }
    | {
        /** The launcher's answer to one `lookups` event; none without a host. */
        method: "answerLookups";
        question: number;
        answer: ResidentCheckLookups | undefined;
      }
    /**
     * Deliver queued notifications once, even if more keep arriving. With
     * `compare`, a watch may be missing, so every input is compared as well.
     */
    | { method: "flushNotifications"; compare?: true }
    | { method: "whenIdle" }
    | { method: "close" };

  /**
   * Each operation receives its own correlated completion or failure.
   *
   * @evidence contracts/common.md#principled-implementation A per-facade monotonic id distinguishes concurrent pending operations.
   * @evidence contracts/common.md#clear-and-simple-design Correlation is one field intersected with the operation union.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An id identifies the actual request rather than an assumed ordered result.
   * @evidence contracts/common.md#meaningful-documentation Prose states correlation and terminal outcomes.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The representation performs no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This type runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Request identity grants no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The facade owns pending correlation entries.
   */
  export type Request = { id: number } & Operation;

  /**
   * Callbacks and answers use one FIFO port, preserving their causal order.
   * Change callbacks carry the worker's revision after the notification. A
   * recoverable error carries `reload` when the lost watch covered a config,
   * response file or other input that selects execution (#3218). The answer to
   * a refresh carries `covered` when no loss is left as it is posted. The
   * answer to a comparison carries whether it reached every input.
   *
   * @evidence contracts/common.md#principled-implementation Event tags distinguish callbacks from correlated success or failure, and one MessagePort orders callback transmission before operation completion.
   * @evidence contracts/common.md#clear-and-simple-design One union carries observed changes, coverage reports, recoverable errors and request outcomes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Failures retain serialized causes and actual observed input paths; no expected response replaces them.
   * @evidence contracts/common.md#meaningful-documentation Prose states causal FIFO ordering.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The union describes portable message data without a native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each message belongs to its actual event or operation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Message and correlation retention belongs to worker and facade implementations.
   */
  export type Reply =
    | { id: number; ok: true; compared?: boolean; covered?: true }
    | { id: number; ok: false; error: unknown }
    /** With a time when the load of a build can have written the input. */
    | {
        event: "input";
        change: WatchInputChange;
        membershipRevision: number;
        changedAt?: number;
        seenAt?: number;
      }
    /** Consecutive named compiler edits after the first, in arrival order. */
    | { event: "edits"; paths: string[]; membershipRevision: number }
    /** `seenAt` is there when the clock of a server wrote `changedAt`. */
    | {
        event: "rewrite";
        change: WatchInputChange;
        changedAt: number;
        seenAt?: number;
      }
    | { event: "topology"; membershipRevision: number }
    | { event: "candidates"; question: number; paths: readonly string[] }
    | { event: "lookups"; question: number }
    | { event: "debug"; text: string }
    | { event: "error"; location: string; error: unknown; reload?: true }
    /** The topology could not be opened; nothing else follows. */
    | { event: "failure"; error: unknown }
    | { event: "roots" | "unavailable"; roots: readonly string[] };

  /**
   * What a shared thread receives beside its topologies' own ports (#2309).
   *
   * @evidence contracts/common.md#principled-implementation Opening carries the options and the transferred port together, and retirement is explicit.
   * @evidence contracts/common.md#clear-and-simple-design Two messages describe the thread's whole life.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Topology operations never travel here.
   * @evidence contracts/common.md#meaningful-documentation The summary separates this lane from the topologies' ports.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The type executes nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type grants no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type acquires nothing; the thread's owner releases it.
   */
  export type Opening =
    | { options: Options; port: MessagePort }
    | { retire: true };

  /**
   * The launcher's end of one topology: a worker of its own, or a connection to
   * a shared one.
   *
   * @evidence contracts/common.md#principled-implementation The members are what AsyncWatchTopology uses of a Node worker, with their meanings.
   * @evidence contracts/common.md#clear-and-simple-design One structural type lets a worker and a connection stand in the same place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Error and exit stay separate events, so neither owner hides a death.
   * @evidence contracts/common.md#meaningful-documentation The summary names both implementations.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The type executes nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type grants no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type acquires nothing; its implementations own their threads and ports.
   */
  export interface Endpoint {
    on: Listen;
    once: ListenOnce;
    postMessage: Post;
    terminate: Terminate;
  }

  type Listen = {
    (event: "message", listener: (reply: Reply) => void): unknown;
    (event: "error", listener: (error: unknown) => void): unknown;
  };
  type ListenOnce = (
    event: "exit",
    listener: (code: number) => void,
  ) => unknown;
  type Post = (request: Request) => void;
  type Terminate = () => Promise<unknown>;
}
