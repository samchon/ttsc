import {
  MessageChannel,
  type MessagePort,
  receiveMessageOnPort,
} from "node:worker_threads";

import { runtimeExecutableIdentity } from "../../internal/runtimeExecutableIdentity";
import type { PluginContentIdentities } from "../../plugin/internal/source/PluginContentIdentities";
import type { StartHostProcess } from "../../system/process/StartHostProcess";
import type { ResidentTransformServeHost } from "./ResidentTransformServeHost";
import { ResidentTransformServeHosts } from "./ResidentTransformServeHosts";

/**
 * The synchronous line from a transform worker to the resident hosts of the
 * thread that started it.
 *
 * The transform runs synchronously on its worker thread, and a resident host's
 * answer arrives as stream events. The worker therefore posts a call through a
 * dedicated message port and blocks on a shared flag; the calling thread
 * answers it from {@link ResidentTransformServeHosts}, posts the answer and
 * raises the flag, and the worker takes the answer with receiveMessageOnPort.
 * Hosts live on the calling thread, so every worker reaches the same host for
 * the same invocation and none ends with a worker.
 *
 * @evidence contracts/common.md#principled-implementation Node's documented synchronous receive and Atomics wait carry one call at a time; the answer is always posted before the flag is raised, and a failed host call posts undefined so the worker runs the one-shot command.
 * @evidence contracts/common.md#clear-and-simple-design open serves calls on the calling thread and call makes them on the worker; the registry decides each answer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No global state is replaced: each request gets its own port and flag, closed when the request settles.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state why the line is synchronous and where hosts live.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Message ports and Atomics behave the same on every platform; native work belongs to the hosts.
 * @evidence contracts/performance.md#efficient-algorithms One structured clone each way per call; the worker sleeps while it waits.
 * @evidence contracts/performance.md#reuse-equivalent-work Every worker shares the calling thread's hosts.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The port and its four-byte flag live for one request; close releases the port.
 */
export namespace ResidentTransformChannel {
  /**
   * The worker's end: a port and the flag the answer raises.
   *
   * @evidence contracts/common.md#principled-implementation Both members are transferable or shareable across the worker boundary.
   * @evidence contracts/common.md#clear-and-simple-design A plain record joins the worker request.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No member is a substitute for a real port.
   * @evidence contracts/common.md#meaningful-documentation Members state their meaning.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A record performs no operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A record shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The request owns both members.
   */
  export interface IEnd {
    /** Port the worker posts calls to and receives answers from. */
    port: MessagePort;

    /** One Int32 the calling thread raises when an answer was posted. */
    flag: Int32Array;
  }

  /**
   * What the caller of a transform knows about its last answer: the answer a
   * resident host named, and the inputs changed since. It joins the request's
   * call to a resident host.
   *
   * @evidence contracts/common.md#principled-implementation The host answers in difference only from a name it gave and a complete certificate its Program can follow; otherwise it answers in full.
   * @evidence contracts/common.md#clear-and-simple-design One record carries the caller's knowledge to the call.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is assumed when a field is absent: the host answers in full.
   * @evidence contracts/common.md#meaningful-documentation Members state their meaning.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A record performs no operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record runs no algorithm.
   * @evidence contracts/performance.md#reuse-equivalent-work A named answer lets the host send only what changed.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the values.
   */
  export interface IReuse {
    /** Name of the answer the caller holds. */
    generation?: string;
    /** Certified Program base when the caller needs all output. */
    programGeneration?: string;

    /** Certificate of the changes since that answer. */
    changed?: readonly string[];
    complete?: boolean;
    invalidate?: boolean;

    /**
     * The owner that can hold the last host this request reaches until a newer
     * request moves the lease or {@link ResidentTransformServeHosts.release}
     * ends it.
     */
    lease?: object;
  }

  /**
   * Serve one request's calls on the calling thread. Bind its lease here so
   * message delivery cannot change the order of competing requests.
   *
   * @param reuse What the caller holds; it joins the request's calls.
   * @param start Starts a host of this thread.
   * @returns The worker's end, to transfer with the request, the function that
   *   closes the line once the request settles, and the name the host gave its
   *   last answer, if it gave one.
   * @evidence contracts/common.md#principled-implementation Each call is answered by the registry and acknowledged by the flag even when the registry fails.
   * @evidence contracts/common.md#clear-and-simple-design One listener per request.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed call is answered undefined, never left waiting.
   * @evidence contracts/common.md#meaningful-documentation The returned members are documented.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Message ports behave the same on every platform.
   * @evidence contracts/performance.md#efficient-algorithms One listener and one clone per answer.
   * @evidence contracts/performance.md#reuse-equivalent-work Calls share this process's hosts.
   * @evidence contracts/performance.md#bound-retention-and-release-resources close removes the listener and closes both ends.
   */
  export function open(
    reuse?: IReuse,
    start?: StartHostProcess,
  ): {
    end: IEnd;
    close(): void;
    generation(): string | undefined;
  } {
    const { port1, port2 } = new MessageChannel();
    const flag = new Int32Array(new SharedArrayBuffer(4));
    let generation: string | undefined;
    const { lease, ...certificate } = reuse ?? {};
    const dispatch = ResidentTransformServeHosts.dispatch(lease);
    port1.on("message", (call: ResidentTransformServeHosts.ICall) => {
      generation = undefined;
      void dispatch(
        reuse === undefined
          ? call
          : {
              ...call,
              ...certificate,
              // The worker joins the graph with other stages' graphs.
              wholeGraph: true,
            },
        start,
      )
        .catch(() => undefined)
        .then((answer) => {
          generation = answer?.generation;
          port1.postMessage(answer ?? null);
          Atomics.store(flag, 0, 1);
          Atomics.notify(flag, 0);
        });
    });
    return {
      end: { port: port2, flag },
      close: () => port1.close(),
      generation: () => generation,
    };
  }

  /**
   * Make one call from the worker and wait for its answer, or `undefined` for
   * the one-shot command. Fingerprint the binary here so a cold read never
   * blocks the thread serving other workers.
   *
   * @evidence contracts/common.md#principled-implementation The flag is lowered before the call and the answer is read only after it is raised, so an answer belongs to its call.
   * @evidence contracts/common.md#clear-and-simple-design Post, wait and receive in one function.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing answer runs the one-shot command instead of guessing.
   * @evidence contracts/common.md#meaningful-documentation The summary states both outcomes.
   * @evidence contracts/portability.md#os-neutral-implementation The shared executable reader checks native file and target identity before dispatch.
   * @evidence contracts/performance.md#efficient-algorithms A digest miss streams the binary once. Only the fingerprint crosses the port alongside the request.
   * @evidence contracts/performance.md#reuse-equivalent-work The load's store can prove unchanged bytes. Unavailable identity prevents process reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The answer transfers to the caller.
   */
  export function call(
    end: IEnd,
    request: ResidentTransformServeHosts.ICall,
    identities?: PluginContentIdentities.Store,
  ): ResidentTransformServeHost.IAnswer | undefined {
    const binaryIdentity = runtimeExecutableIdentity(
      request.binary,
      identities,
    );
    if (binaryIdentity === undefined) return undefined;
    Atomics.store(end.flag, 0, 0);
    end.port.postMessage({ ...request, binaryIdentity });
    Atomics.wait(end.flag, 0, 0);
    const received = receiveMessageOnPort(end.port);
    return (
      (received?.message as ResidentTransformServeHost.IAnswer | null) ??
      undefined
    );
  }
}
