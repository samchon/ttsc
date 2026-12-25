import { OwnedSynchronousProcess } from "./OwnedSynchronousProcess";

/**
 * Whether every native command of a request on this thread certainly ended.
 *
 * A thread that lets another one start its commands can lose the answer. The
 * command may then still read the folders of the build, so this request removes
 * and hands over nothing any more (samchon/ttsc#1628).
 *
 * That holds as long as the process lives. After it, each folder is judged by
 * the owner it already names: the lock of the key (`LockHolder`), the lease of
 * the Go cache and the name of a temporary directory. Nothing more is written
 * for it, because a file nobody can take back would block its key for good
 * (samchon/ttsc#2915). A command that outlives its process does no harm to a
 * successor: besides Go's own cache, which any number of builds share, it
 * writes only into the temporary folder of its own build.
 *
 * @evidence contracts/common.md#principled-implementation Only the certified end of a command lets its request release what the command could read; the recorded owners decide once the process is gone.
 * @evidence contracts/common.md#clear-and-simple-design One flag for each request answers every release, and no second record of ownership lies beside the locks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither a timer nor a missing process counts as the end of a command.
 * @evidence contracts/common.md#meaningful-documentation The prose states whose loss this covers, for how long, and who decides afterwards.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The state lies in memory; the owners of the processes and files carry the platform differences.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups operations of constant cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work No result is computed.
 * @evidence contracts/performance.md#bound-retention-and-release-resources What a lost command holds stays until its process ends, and falls to the recovery of its lock, lease or name then.
 */
export namespace SourceNativeRetirement {
  /**
   * Run the synchronous work of one request with a state of its own.
   *
   * @evidence contracts/common.md#principled-implementation Finally restores the state of the caller, also when the work throws.
   * @evidence contracts/common.md#clear-and-simple-design One saved reference supports a nested request.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Work that goes on asynchronously is not covered.
   * @evidence contracts/common.md#meaningful-documentation The prose names the synchronous extent.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No native operation runs here.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One assignment before and one after the work.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every request runs its own work.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The state goes with the call.
   */
  export function run<T>(task: () => T): T {
    const previous = current;
    current = { unsettled: false };
    try {
      return task();
    } finally {
      current = previous;
    }
  }

  /**
   * Announce a native command. A request that lost one starts no other.
   *
   * @evidence contracts/common.md#principled-implementation The command counts as running before anybody can start it, so no answer that gets lost goes unnoticed.
   * @evidence contracts/common.md#clear-and-simple-design The thread waits for each command, so one flag stands for the only one that can be open.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A lost command refuses the next one instead of being forgotten.
   * @evidence contracts/common.md#meaningful-documentation The prose states the refusal, and its message the reason.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No native operation runs here.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One comparison and one assignment.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each command is announced anew.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The flag lies in the state `run` owns.
   */
  export function begin(): void {
    if (current.unsettled)
      throw new Error(
        "ttsc: an earlier native command has not certainly ended, so no other one starts",
      );
    current.unsettled = true;
  }

  /**
   * Accept the word of the process owner that the announced command ended or
   * never started. Without that word the command stays open.
   *
   * @evidence contracts/common.md#principled-implementation Only the owner that joined the process, or refused to start it, may call this.
   * @evidence contracts/common.md#clear-and-simple-design One transition ends what `begin` announced.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure of the exchange has no transition of its own; it leaves the command open.
   * @evidence contracts/common.md#meaningful-documentation The prose states whose word counts and what its absence means.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No native operation runs here.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One assignment.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each command ends once.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The flag lies in the state `run` owns.
   */
  export function settle(): void {
    current.unsettled = false;
  }

  /**
   * Whether this request may remove or hand over what its commands read.
   *
   * @evidence contracts/common.md#principled-implementation The answer is the certified state of the request's own command.
   * @evidence contracts/common.md#clear-and-simple-design One question serves every owner that has more to do than one removal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is guessed from a clock or a process id.
   * @evidence contracts/common.md#meaningful-documentation The prose states what the answer allows.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No native operation runs here.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One reading of one flag.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The flag itself is the current answer.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is acquired.
   */
  export function canRelease(): boolean {
    return !current.unsettled;
  }

  /**
   * Release a resource, unless a lost command may still read it. Then it stays
   * as it is until this process ends.
   *
   * A release that fails reaches the owner of the request even where a caller
   * in between turns the error into an answer.
   *
   * @param cleanup Removes or hands over the resource.
   * @param taskFailure Why the work before failed, if it did. It is an object
   *   because the work can also throw `undefined`. Both failures are thrown
   *   together; the caller already throws the first one otherwise.
   * @evidence contracts/common.md#principled-implementation The release runs only when every command certainly ended, and its failure is recorded with the owner of the request before it is thrown.
   * @evidence contracts/common.md#clear-and-simple-design One operation carries the condition and both failures for every resource.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A skipped release is not reported as done, and no failure replaces the other.
   * @evidence contracts/common.md#meaningful-documentation The prose states when nothing happens, who learns of a failure and why the earlier one comes in an object.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The given release owns its native operations.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One reading of the flag besides the given release.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each resource is released once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A skipped release leaves the resource to the recovery of its recorded owner.
   */
  export function release(
    cleanup: () => void,
    taskFailure?: { error: unknown },
  ): void {
    if (!canRelease()) return;
    try {
      cleanup();
    } catch (error) {
      const failure =
        taskFailure === undefined
          ? error
          : new AggregateError(
              [taskFailure.error, error],
              "ttsc: task and resource cleanup failed",
              { cause: taskFailure.error },
            );
      OwnedSynchronousProcess.reportFailure(failure);
      throw failure;
    }
  }
}

/** The request on this thread. Work outside one announces no command. */
let current = { unsettled: false };
