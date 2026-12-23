import { spawn } from "node:child_process";

import { HostProcessStart } from "./HostProcessStart";
import { ResidentCheckProcessHost } from "./ResidentCheckProcessHost";
import type { ResidentCheckProcessOptions } from "./ResidentCheckProcessOptions";
import type { ResidentCheckRequest } from "./ResidentCheckRequest";
import type { ResidentCheckResult } from "./ResidentCheckResult";
import type { StartHostProcess } from "./StartHostProcess";

/**
 * Check client of one resident host: it serializes requests and keeps the file
 * list each project's answers refer to.
 *
 * The transport below it, {@link ResidentCheckProcessHost}, owns the child, its
 * pipes and its end, on the thread of the caller. A thread of its own cost up
 * to 18 MiB for the whole watch (samchon/ttsc#2350). The transport hears an end
 * before it judges it, so synchronous work beside a stop cannot turn a good end
 * into a failure (samchon/ttsc#1758).
 *
 * Another thread's start or command can hold the lock of the starts for long.
 * The client waits for it without blocking its loop, so a stop is heard, and a
 * client disposed meanwhile starts no host. Requests made before the start wait
 * for it, and a start that fails rejects them.
 *
 * The client keeps the last file list the host sent for each project and tells
 * the host so. A host whose Program still has those files then answers with one
 * field, and the caller gets the kept array itself (samchon/ttsc#2771). Replies
 * arrive in request order, so the kept list is always the one the host means. A
 * released project leaves no list, and neither does a disposed client.
 *
 * The caller owns disposal. Live requests have no deadline, and their number and
 * size have no cap.
 *
 * @evidence contracts/common.md#principled-implementation A kept list is replaced, given back or ended by the replies themselves, in their order, so it is the list the host compares with.
 * @evidence contracts/common.md#clear-and-simple-design The client owns serialization and the kept lists; the transport owns framing, order and the child's end.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A reply that means a list the client does not hold carries none instead of an older one.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the division, why no thread stands between, the wait for the start, the kept lists and disposal.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The transport and the start operation deal with the platform.
 * @evidence contracts/performance.md#efficient-algorithms A request costs one serialization and constant map work beside the transport's own.
 * @evidence contracts/performance.md#reuse-equivalent-work One child serves every request, and an unchanged file list is neither sent nor parsed again.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One list is kept per live project of the host, until its release or the client's disposal.
 */
export class ResidentCheckProcess {
  /** The last usable file list the host sent, by the project it was sent for. */
  private readonly programFiles = new Map<string, readonly string[]>();
  /** Rejects if no host was started. */
  private readonly host: Promise<ResidentCheckProcessHost>;
  private readonly exited: Promise<void>;
  private disposed = false;
  /** Give up the start, which does nothing once the host runs. */
  private abandon: ((reason: Error) => void) | undefined;

  /**
   * Start the host, at once if no other thread starts one.
   *
   * @param options How to start it.
   * @param start The start operation, `spawn` of Node by default.
   * @param lock The lock of the threads that start hosts.
   */
  public constructor(
    options: ResidentCheckProcessOptions,
    start: StartHostProcess = spawn,
    lock: Int32Array = HostProcessStart.lock,
  ) {
    this.host = new Promise((resolve, reject) => {
      this.abandon = reject;
      HostProcessStart.whenFree(lock, () => {
        if (!this.disposed)
          resolve(new ResidentCheckProcessHost(options, start));
      }).catch(reject);
    });
    // Without a host there is no end to await.
    this.exited = this.host.then(
      (host) => host.waitForExit(),
      () => {},
    );
    // Whoever waits hears a rejection; a disposal alone awaits nothing.
    void this.exited.catch(() => {});
  }

  /**
   * Send one cycle and wait for its reply. A payload that cannot be serialized
   * rejects only this call; a failed transport rejects every admitted call and
   * every later one.
   *
   * @evidence contracts/common.md#principled-implementation The claim to hold a list is made from the state at the request, and the reply decides it in request order.
   * @evidence contracts/common.md#clear-and-simple-design Serialization and list keeping stand here; pairing and validation belong to the transport.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every failure is a rejection, never a fabricated check result.
   * @evidence contracts/common.md#meaningful-documentation Native prose separates the failure of one call from the failure of the transport.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths are JSON data here.
   * @evidence contracts/performance.md#efficient-algorithms Serialization visits the payload once.
   * @evidence contracts/performance.md#reuse-equivalent-work Each cycle is effectful and is sent, but an unchanged list is the kept array.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The transport keeps one slot per call until its reply or the retirement.
   */
  public async request(
    payload: ResidentCheckRequest,
  ): Promise<ResidentCheckResult> {
    const project =
      payload.project === undefined ? "" : JSON.stringify(payload.project);
    // Serialized before the wait, so the claim is of the moment of the call.
    const line = `${JSON.stringify(
      this.programFiles.has(project)
        ? { ...payload, programFilesHeld: true }
        : payload,
    )}\n`;
    const reply = await (await this.host).request(line);
    if (payload.release === true) this.programFiles.delete(project);
    return this.withProgramFiles(reply, project);
  }

  /**
   * Retire the host and reject its waiting callers without waiting for its end.
   * A host whose start still waits is never started.
   *
   * @evidence contracts/common.md#principled-implementation The transport's retirement is the only one of a started host, and it follows the requests made before the disposal.
   * @evidence contracts/common.md#clear-and-simple-design The client adds only the release of its lists and of a start that still waits.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Disposal proves no end; waitForExit does.
   * @evidence contracts/common.md#meaningful-documentation The summary states what is not awaited.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The transport ends the child.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The transport visits its waiting callers.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Disposal computes nothing reusable.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The kept lists are released at once and the child by its retirement.
   */
  public dispose(): void {
    this.disposed = true;
    this.abandon?.(new Error("ttsc: resident check host disposed"));
    void this.host.then(
      (host) => host.dispose(),
      () => {},
    );
    this.programFiles.clear();
  }

  /**
   * Retire the host and await its actual end. Which ends count as an ordinary
   * stop is the verdict of {@link ResidentCheckProcessHost.close}; any other end
   * rejects every call. Without a started host there is nothing to await.
   *
   * @evidence contracts/common.md#principled-implementation Success is the transport's strict verdict on the child's actual close.
   * @evidence contracts/common.md#clear-and-simple-design Disposal and the transport's close follow each other.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The verdict passes unchanged.
   * @evidence contracts/common.md#meaningful-documentation The prose names who decides and what a repeated call yields.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The transport interprets each platform's status.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Closing adds nothing to the transport's work.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated calls share one retirement.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The child, its pipes and timers are released when it settles.
   */
  public close(): Promise<void> {
    this.dispose();
    return this.host.then(
      (host) => host.close(),
      () => {},
    );
  }

  /**
   * Await the end of the host, whatever its status, before it is replaced.
   * Waiting retires nothing, and an end that cannot be proven rejects.
   *
   * @evidence contracts/common.md#principled-implementation Only the child's actual close lets a replacement start.
   * @evidence contracts/common.md#clear-and-simple-design Recovery needs the end alone, apart from the strict status.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unproven end stays a rejection.
   * @evidence contracts/common.md#meaningful-documentation The prose states the use, the passive wait and the failure.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The transport observes the close.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The method returns a promise that exists.
   * @evidence contracts/performance.md#reuse-equivalent-work Every waiter shares that promise.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Waiting acquires nothing.
   */
  public waitForExit(): Promise<void> {
    return this.exited;
  }

  /** Keep a reply's file list, or put the kept one into a reply that means it. */
  private withProgramFiles(
    reply: ResidentCheckResult & { programFilesHeld?: boolean },
    project: string,
  ): ResidentCheckResult {
    const { programFilesHeld, ...result } = reply;
    if (result.programFiles !== undefined)
      this.programFiles.set(project, result.programFiles);
    else if (programFilesHeld === false) this.programFiles.delete(project);
    else if (programFilesHeld === true) {
      const programFiles = this.programFiles.get(project);
      if (programFiles !== undefined) return { ...result, programFiles };
    }
    return result;
  }
}
