import {
  type ChildProcess,
  type SpawnOptions,
  spawn as spawnChild,
} from "node:child_process";
import { Worker, type WorkerOptions } from "node:worker_threads";

import type { StartedChild } from "./StartedChild";
import { runSynchronously } from "./runSynchronously";

/**
 * A child together with everything it started.
 *
 * {@link end} kills the tree of any program. The other entries serve the
 * background workers of ttsx.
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
 * launcher does on every path that ends a run. An owner can also end without
 * running that path: killed, crashed, or ended at once by a signal while it
 * blocked. The child therefore follows its owner ({@link followOwner}): on
 * Windows the owner's job object ends it with the owner, and a POSIX child ends
 * its own group once it is no longer the owner's child.
 *
 * @evidence contracts/common.md#principled-implementation Each platform ends the tree through the grouping its kernel already keeps: the job object libuv assigns on Windows, and a process group on POSIX; the kernel's reparenting of an orphan tells a POSIX child its owner ended, however it ended.
 * @evidence contracts/common.md#clear-and-simple-design A worker is spawned and stopped here and follows its owner from inside. A program that another owner started is ended by one call.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No name matching: only the child, the group it leads, or what the system itself calls its descendants is ended.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain each platform's grouping and what a grouped child no longer receives.
 * @evidence contracts/portability.md#os-neutral-implementation Process groups exist only on POSIX and job objects only on Windows; the namespace isolates that one difference behind its entries.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups the entries; each states its own cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The namespace computes nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The namespace holds nothing; its entries document their handles.
 */
export namespace ProcessTree {
  /**
   * What the namespace asks of the operating system.
   *
   * @evidence contracts/common.md#principled-implementation The platform and its two effects decide the whole grouping, so they are supplied together.
   * @evidence contracts/common.md#clear-and-simple-design One platform and two calls.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The calls keep Node's own meaning, a refusal included.
   * @evidence contracts/common.md#meaningful-documentation Each member states what one call does.
   * @evidence contracts/portability.md#os-neutral-implementation The platform is a value, so each grouping rule can be decided on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration holds nothing.
   */
  export interface System {
    /** The platform whose grouping applies. */
    platform: NodeJS.Platform;

    /**
     * Start one child.
     *
     * @evidenceExclude contracts/common.md#principled-implementation A signature; Node owns the start.
     * @evidence contracts/common.md#clear-and-simple-design The shape of Node's own spawn with every argument given.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts It stands for the native call in the product and is passed by a test that checks the request.
     * @evidence contracts/common.md#meaningful-documentation States what one call does.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller decides the platform options.
     * @evidenceExclude contracts/performance.md#efficient-algorithms A signature.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signature.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller of the namespace owns the child.
     */
    spawn(
      command: string,
      args: readonly string[],
      options: SpawnOptions,
    ): ChildProcess;

    /**
     * Signal a process, or a POSIX group by its negated leader. Throws when it
     * cannot be signalled.
     *
     * @evidenceExclude contracts/common.md#principled-implementation A signature; the kernel owns the delivery.
     * @evidence contracts/common.md#clear-and-simple-design The shape of Node's own `process.kill`.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A refusal is thrown, never reported as delivered.
     * @evidence contracts/common.md#meaningful-documentation States the group form and the failure.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller decides which form a platform has.
     * @evidenceExclude contracts/performance.md#efficient-algorithms A signature.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signature.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It holds nothing.
     */
    kill(pid: number, signal: NodeJS.Signals): void;
  }

  /** This process's own operating system. */
  const NATIVE: System = {
    platform: process.platform,
    spawn: (command, args, options) => spawnChild(command, args, options),
    kill: (pid, signal) => {
      process.kill(pid, signal);
    },
  };

  /**
   * Start `command` as a child that {@link stop} ends with its descendants.
   *
   * @param command The executable.
   * @param args Its arguments.
   * @param options Spawn options, except grouping, which this owns.
   * @param system The operating system to ask.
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
    system: System = NATIVE,
  ): ChildProcess {
    return system.spawn(command, args, {
      ...options,
      detached: grouped(system.platform),
    });
  }

  /**
   * End a child {@link spawn} started, with its descendants, and resolve once it
   * has closed. A child that already ended resolves at once.
   *
   * @param child The child.
   * @param system The operating system to ask.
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
  export function stop(
    child: ChildProcess,
    system: System = NATIVE,
  ): Promise<void> {
    return new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null)
        return resolve();
      child.once("close", () => resolve());
      killSync(child, system);
    });
  }

  /**
   * Synchronously signal a child {@link spawn} started, with its descendants,
   * without waiting for close. Used by synchronous exit handlers such as
   * `ttsc/register` where awaiting close is impossible.
   *
   * It kills rather than asks. A worker runs the preloads of the program, and
   * one that handles `SIGTERM` gets no turn while the worker builds. The run
   * would then end only once the worker had built everything it was given.
   *
   * WARNING (samchon/ttsc#3599): a child the system refused to start has no
   * process id and receives nothing. Node would pass the unset id of its handle
   * to the system, where id 0 means the caller's own process group.
   *
   * @param child The child.
   * @param system The operating system to ask.
   * @evidence contracts/common.md#principled-implementation Kills the POSIX process group or falls back to the child; a child without a process id never started and has nothing to end. Nothing it does is wanted any more, and no handler of the child can put its end off.
   * @evidence contracts/common.md#clear-and-simple-design Shared by stop and synchronous exit cleanup so termination logic lives in one place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No process enumeration or name matching; only the spawned child or its group is signalled.
   * @evidence contracts/common.md#meaningful-documentation States why synchronous signalling exists alongside async stop, and why a refused child is left alone.
   * @evidence contracts/portability.md#os-neutral-implementation Uses negative-pid group signalling on POSIX and Node's default kill on Windows.
   * @evidence contracts/performance.md#efficient-algorithms One guard check and one signal call.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Signalling is an effect on one child.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no handle or listener.
   */
  export function killSync(child: ChildProcess, system: System = NATIVE): void {
    if (
      child.pid === undefined ||
      child.exitCode !== null ||
      child.signalCode !== null
    )
      return;
    if (grouped(system.platform))
      try {
        system.kill(-child.pid, "SIGKILL");
        return;
      } catch {
        // The group is gone or refuses the signal; end the child itself.
      }
    child.kill("SIGKILL");
  }

  /**
   * Kill a child and everything it started, also programs that are no Node
   * processes and what is left of a child that ended before.
   *
   * On POSIX the caller starts the child with `detached: true`, which makes it
   * the leader of a group. The group outlives its leader, so its rest is killed
   * as well. Without a group only the child is. Windows has no such unit.
   * `taskkill` finds the descendants by their parents, and below a child that
   * ended it finds none, so nothing happens then.
   *
   * A system gives an id to another process once nobody has it: on Windows
   * after the end of the child, on POSIX after the end of the last member of
   * its group. Nothing tells here whether a POSIX group still has members, so
   * call this at the end of the child and not later.
   *
   * It returns without waiting for an end, so an `exit` listener can use it.
   *
   * @param child The root of the tree. An owner that knows only an id supplies
   *   the three members itself.
   * @param system The operating system to ask.
   * @param run Runs a command and tells its status, or throws why there is
   *   none.
   * @returns Why the system refused, or undefined. A tree that is already gone
   *   is no refusal. The caller can clean up first and report it afterwards.
   * @evidence contracts/common.md#principled-implementation A POSIX group is addressed by its leader's id for as long as one member lives, and Windows is asked only while the root still holds its id.
   * @evidence contracts/common.md#clear-and-simple-design One call for every owner of a foreign tree. {@link stop} and {@link killSync} keep the workers that this namespace started.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refusal is an answer and never dropped. After a refusal by taskkill the root itself is still killed.
   * @evidence contracts/common.md#meaningful-documentation The prose states what each platform reaches, what it cannot reach after the root ended, and what is returned.
   * @evidence contracts/portability.md#os-neutral-implementation The platform is a value. Both ways to end a tree are supported interfaces of their systems.
   * @evidence contracts/performance.md#efficient-algorithms One signal, or one short command on Windows.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Killing is an effect on one tree.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing is retained, and the command has a deadline.
   */
  export function end(
    child: Pick<StartedChild, "pid" | "running" | "signal">,
    system: Pick<System, "kill" | "platform"> = NATIVE,
    run: (command: string, args: readonly string[]) => number | null = question,
  ): Error | undefined {
    const { pid } = child;
    if (pid === undefined) return undefined;
    try {
      if (grouped(system.platform)) {
        system.kill(-pid, "SIGKILL");
        return undefined;
      }
      if (!child.running) return undefined;
      const args = ["/PID", String(pid), "/T", "/F"];
      const status = run("taskkill", args);
      if (status === 0 || status === TASKKILL_NOT_FOUND) return undefined;
      throw new Error(`taskkill ${args.join(" ")} ended with status ${status}`);
    } catch (error) {
      child.signal("SIGKILL");
      return (error as NodeJS.ErrnoException).code === "ESRCH"
        ? undefined
        : (error as Error);
    }
  }

  /**
   * In a child {@link spawn} started, end this process and its descendants once
   * `owner`, the process that spawned it, has ended, however it ended.
   *
   * The child's own thread may block for minutes in a synchronous build, so a
   * worker thread watches. A POSIX child that outlives its parent is reparented
   * by the kernel, so a parent id other than `owner` means the owner is gone,
   * and the watcher kills the group this child leads, its compilers included.
   * It kills rather than asks, as {@link killSync} does; the next run sweeps
   * what the child leaves. Windows needs no watcher: the owner's job object
   * ends the child when the owner ends, and the child's own job ends its
   * descendants.
   *
   * @param owner The process id of the owner that spawned this child.
   * @param platform The platform this child runs on.
   * @param watch Starts the watcher thread.
   * @evidence contracts/common.md#principled-implementation The kernel's reparenting of an orphan is the owner's end whatever ended it, a signal's default action, SIGKILL or a crash, so no cleanup path of the owner is relied on.
   * @evidence contracts/common.md#clear-and-simple-design One call at the child's start; the watcher needs nothing from the owner but its id.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the group this child leads is killed, or the child alone when the group cannot be signalled; an owner already gone ends the child at once.
   * @evidence contracts/common.md#meaningful-documentation Native prose states why a thread watches, why the parent id is the evidence, why the group is killed and why Windows needs nothing.
   * @evidence contracts/portability.md#os-neutral-implementation Reparenting and process groups are POSIX's; Windows ends the tree through libuv's job objects, so the watcher starts only on POSIX.
   * @evidence contracts/performance.md#efficient-algorithms One worker thread reading the parent id every 100 ms.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Watching computes nothing.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The unreferenced watcher keeps no process alive and ends with it.
   */
  export function followOwner(
    owner: number,
    platform: NodeJS.Platform = process.platform,
    watch: (
      script: string,
      options: WorkerOptions,
    ) => Pick<Worker, "on" | "unref"> = (script, options) =>
      new Worker(script, options),
  ): void {
    if (!grouped(platform)) return;
    try {
      // No preload of the child's, its runtime hooks or a program's, runs in
      // the watcher.
      const watcher = watch(FOLLOW_OWNER, {
        env: {},
        eval: true,
        execArgv: [],
        workerData: { owner, interval: FOLLOW_OWNER_INTERVAL_MS },
      });
      watcher.on("error", () => undefined);
      watcher.unref();
    } catch {
      // Without a thread the owner's own stop remains the only end.
    }
  }

  /** Whether children lead process groups of their own (POSIX). */
  const grouped = (platform: NodeJS.Platform): boolean => platform !== "win32";

  /** Ask a command of the system that ends within moments for its status. */
  const question = (
    command: string,
    args: readonly string[],
  ): number | null => {
    const result = runSynchronously(command, args, {
      deadlineMs: QUESTION_DEADLINE_MS,
      origin: "process-tree-end",
      output: "pipes",
      windowsHide: true,
    });
    if (result.error !== undefined) throw result.error;
    return result.status;
  };

  const QUESTION_DEADLINE_MS = 10_000;

  /** The status of `taskkill` for an id that no process has. */
  const TASKKILL_NOT_FOUND = 128;

  /** How often a child reads its parent id while it follows its owner. */
  const FOLLOW_OWNER_INTERVAL_MS = 100;

  /** The watcher thread of {@link followOwner}. */
  const FOLLOW_OWNER = [
    'const { workerData } = process.getBuiltinModule("node:worker_threads");',
    "const end = () => {",
    '  try { process.kill(-process.pid, "SIGKILL"); }',
    '  catch { process.kill(process.pid, "SIGKILL"); }',
    "};",
    "if (process.ppid !== workerData.owner) end();",
    "setInterval(() => {",
    "  if (process.ppid !== workerData.owner) end();",
    "}, workerData.interval);",
  ].join("\n");
}
