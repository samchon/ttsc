import type childProcess from "node:child_process";

/**
 * Make every function that starts a process refuse.
 *
 * A unit case proves a decision in process. Starting Go, a compiler, a launcher
 * or any helper is no unit work. Nothing ever starts, without exception.
 *
 * @param target Module object whose functions are replaced.
 * @param runtime Process object. Its `execve`, which only some versions of Node
 *   have, puts another program in this one's place.
 * @param answer Finishes a synchronous command in process, or returns
 *   `undefined` to have it refused.
 * @param refuse Tells the refused deed and throws.
 * @evidence contracts/common.md#principled-implementation Every asynchronous start of Node passes through ChildProcess.prototype.spawn, and the three synchronous functions and execve have no common owner, so the check sits where a program begins instead of matching source text.
 * @evidence contracts/common.md#clear-and-simple-design One function replaces the five starts; keeping refusals belongs to createUnitRefusals and installing the guard to installUnitProcessGuard.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused start throws. Only a command that the supplied answer finishes in process returns.
 * @evidence contracts/common.md#meaningful-documentation States what is refused and that no case is excepted.
 * @evidence contracts/portability.md#os-neutral-implementation The interception uses Node's own functions on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each start costs one join of its own arguments.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every start is refused for the case that asks for it; no answer is shared.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The replacements hold no state; the refusals belong to their owner.
 */
export function guardUnitProcesses(
  target: typeof childProcess,
  runtime: { execve?: unknown },
  answer: (
    command: unknown,
    args: unknown,
  ) => childProcess.SpawnSyncReturns<Buffer> | undefined,
  refuse: (deed: string) => never,
): void {
  const start = (file: unknown, args: unknown): never =>
    refuse(["start", file, ...(Array.isArray(args) ? args : [])].join(" "));
  Object.assign(target.ChildProcess.prototype, {
    spawn: (options: { file: string; args?: readonly string[] }) =>
      start(options.file, options.args?.slice(1)),
  });
  Object.assign(target, {
    execFileSync: start,
    execSync: (command: string) => start(command, []),
    spawnSync: (file: unknown, args: unknown) =>
      answer(file, args) ?? start(file, args),
  });
  if (runtime.execve !== undefined) runtime.execve = start;
}
