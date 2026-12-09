import {
  type ChildProcess,
  type SpawnOptions,
  spawn as spawnChild,
} from "node:child_process";

/**
 * A background child whose own children end when it is stopped.
 *
 * A ttsx background worker runs the compiler as its own child, synchronously.
 * Stopping the worker alone would leave that compiler running and writing into
 * the run directory the launcher removes next. Node gives no portable way to
 * end a descendant, so the tree is ended by each platform's own grouping: on
 * Windows, libuv places every child in a job object that ends its members once
 * the child holding the job ends, so ending the worker ends its compiler; a
 * POSIX worker leads a process group of its own, and stopping signals the whole
 * group.
 *
 * A grouped POSIX child leaves the terminal's process group, so a terminal
 * interrupt no longer reaches it; its owner stops it instead, which the ttsx
 * launcher does on every path that ends a run.
 *
 * @evidence contracts/common.md#principled-implementation Each platform ends the tree through the grouping its kernel already keeps: the job object libuv assigns on Windows, and a process group on POSIX.
 * @evidence contracts/common.md#clear-and-simple-design Two entries: spawn a stoppable child, and stop it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No process listing or name matching: only the group the child leads, or the child itself, is signalled.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain each platform's grouping and what a grouped child no longer receives.
 * @evidence contracts/portability.md#os-neutral-implementation Process groups exist only on POSIX and job objects only on Windows; the namespace isolates that one difference behind the two entries.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups the two entries; each states its own cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The namespace computes nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The namespace holds nothing; its entries document their handles.
 */
export namespace ProcessTree {
  /**
   * Start `command` as a child that {@link stop} ends with its descendants.
   *
   * @param command The executable.
   * @param args Its arguments.
   * @param options Spawn options, except grouping, which this owns.
   * @returns The child.
   * @evidence contracts/common.md#principled-implementation A POSIX child leads a new process group, the unit `stop` signals; Windows children are already grouped by libuv's job object.
   * @evidence contracts/common.md#clear-and-simple-design The caller's options pass through with only grouping set.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Grouping is not left to the caller, so every child `stop` ends was started as a group.
   * @evidence contracts/common.md#meaningful-documentation Parameters and result are stated.
   * @evidence contracts/portability.md#os-neutral-implementation Node's `detached` makes a POSIX process-group leader; on Windows it would open a console and leave libuv's job, so it stays off there.
   * @evidence contracts/performance.md#efficient-algorithms One process start.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call starts a distinct process.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller holds the child until `stop` joins it.
   */
  export function spawn(
    command: string,
    args: readonly string[],
    options: Omit<SpawnOptions, "detached">,
  ): ChildProcess {
    return spawnChild(command, args, { ...options, detached: GROUPED });
  }

  /**
   * End a child {@link spawn} started, with its descendants, and resolve once it
   * has closed. A child that already ended resolves at once.
   *
   * @param child The child.
   * @returns A promise settled when the child has closed.
   * @evidence contracts/common.md#principled-implementation A POSIX group is signalled while its leader still runs, so its pid still names that group; Windows ends the child and its job ends the rest.
   * @evidence contracts/common.md#clear-and-simple-design One stop for every platform; the caller waits on one promise.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A group that cannot be signalled falls back to the child alone rather than reporting the tree ended.
   * @evidence contracts/common.md#meaningful-documentation Parameter and settlement are stated.
   * @evidence contracts/portability.md#os-neutral-implementation A negative pid addresses a POSIX process group; Windows uses Node's default termination.
   * @evidence contracts/performance.md#efficient-algorithms One signal and one close listener.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Stopping is an effect on one child.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Resolves only after the child closed, so its handle can be dropped.
   */
  export function stop(child: ChildProcess): Promise<void> {
    return new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null)
        return resolve();
      child.once("close", () => resolve());
      if (GROUPED && child.pid !== undefined)
        try {
          process.kill(-child.pid, "SIGTERM");
          return;
        } catch {
          // The group is gone or refuses the signal; end the child itself.
        }
      child.kill();
    });
  }

  /** Whether children lead process groups of their own (POSIX). */
  const GROUPED = process.platform !== "win32";
}
