import type childProcess from "node:child_process";

/**
 * Make every function that starts a process refuse, and tell who called it.
 *
 * A unit case proves a decision in process. Starting Go, a compiler, a launcher
 * or any helper is no unit work, so the attempt throws and is also kept for the
 * runner: product code that catches the error must not turn the refusal into an
 * ordinary fallback. Nothing ever starts, without exception.
 *
 * The returned function opens a case and returns the function that lists what
 * the case tried to start.
 *
 * @param target Module object whose functions are replaced.
 * @param answer Finishes a synchronous command in process, or returns
 *   `undefined` to have it refused.
 * @evidence contracts/common.md#principled-implementation Every asynchronous start of Node passes through ChildProcess.prototype.spawn, and the three synchronous functions have no common owner, so the check sits where a process begins instead of matching source text.
 * @evidence contracts/common.md#clear-and-simple-design One function replaces the four starts and one closure scopes the refusals to a case; installing it belongs to installUnitProcessGuard.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused start throws, and it fails the case even when the caller swallows the error. Only a command that the supplied answer finishes in process returns.
 * @evidence contracts/common.md#meaningful-documentation States what is refused, why a swallowed refusal still counts and that no case is excepted.
 * @evidence contracts/portability.md#os-neutral-implementation The interception uses Node's own functions on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each start costs one join of its own arguments.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every start is refused for the case that asks for it; no answer is shared.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Refusals are kept for the open case only and dropped when the next one opens.
 */
export function guardUnitProcesses(
  target: typeof childProcess,
  answer: (
    command: unknown,
    args: unknown,
  ) => childProcess.SpawnSyncReturns<Buffer> | undefined,
): (name: string) => () => readonly string[] {
  let current = "";
  let refusals: string[] = [];
  const refuse = (file: unknown, args: unknown): never => {
    const command = [file, ...(Array.isArray(args) ? args : [])].join(" ");
    refusals.push(command);
    throw new Error(
      `A unit case must not start a process: ${current} ran ${command}`,
    );
  };
  Object.assign(target.ChildProcess.prototype, {
    spawn: (options: { file: string; args?: readonly string[] }) =>
      refuse(options.file, options.args?.slice(1)),
  });
  Object.assign(target, {
    execFileSync: refuse,
    execSync: (command: string) => refuse(command, []),
    spawnSync: (file: unknown, args: unknown) =>
      answer(file, args) ?? refuse(file, args),
  });
  return (name) => {
    current = name;
    const own: string[] = [];
    refusals = own;
    return () => own;
  };
}
