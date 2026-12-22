import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * Refuse every process a unit case starts, except a named case's Node helper.
 *
 * A unit case proves a decision in process. Starting Go, a compiler, a launcher
 * or any other program is the work of the E2E suite, so the attempt throws and
 * is also kept for the runner: product code that catches the error must not turn
 * the refusal into an ordinary fallback.
 *
 * Call this before any case is imported. The returned function opens a case and
 * returns the function that lists what the case tried to start.
 *
 * @evidence contracts/common.md#principled-implementation Every asynchronous start of Node passes through ChildProcess.prototype.spawn, and the three synchronous functions are replaced for ESM and CommonJS importers alike, so the check sits where a process begins instead of matching source text.
 * @evidence contracts/common.md#clear-and-simple-design One function installs the check and one closure scopes it to a case; the runner decides which case is a helper.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is stubbed as a success: a refused start throws, and it fails the case even when the caller swallows the error.
 * @evidence contracts/common.md#meaningful-documentation States what is refused, why a swallowed refusal still counts and when to install the check.
 * @evidence contracts/portability.md#os-neutral-implementation The interception uses Node's own functions on every system, and the permitted executable is compared with process.execPath.
 * @evidence contracts/performance.md#efficient-algorithms Each start costs one scan of its own arguments.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every start is judged for the case that asks for it; no answer is shared.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Refusals are kept for the open case only and handed over when it closes.
 */
export function guardUnitProcesses(): (
  name: string,
  helper: boolean,
) => () => readonly string[] {
  let current = "";
  let permitted = false;
  let refusals: string[] = [];
  const judge = (file: string, args: readonly unknown[]): void => {
    if (
      permitted &&
      file === process.execPath &&
      args.some((value) => HELPER.includes(String(value)))
    )
      return;
    const command = [file, ...args].join(" ");
    refusals.push(command);
    throw new Error(
      `A unit case must not start a process: ${current} ran ${command}`,
    );
  };

  const prototype = childProcess.ChildProcess.prototype as unknown as {
    spawn(options: { file: string; args?: readonly unknown[] }): unknown;
  };
  const spawn = prototype.spawn;
  prototype.spawn = function (options) {
    judge(options.file, options.args?.slice(1) ?? []);
    return spawn.call(this, options);
  };
  const { execFileSync, execSync, spawnSync } = childProcess;
  const listed = (args: unknown): readonly unknown[] =>
    Array.isArray(args) ? args : [];
  Object.assign(childProcess, {
    execFileSync: (file: string, ...rest: unknown[]) => {
      judge(file, listed(rest[0]));
      return Reflect.apply(execFileSync, childProcess, [file, ...rest]);
    },
    execSync: (command: string, ...rest: unknown[]) => {
      judge(command, []);
      return Reflect.apply(execSync, childProcess, [command, ...rest]);
    },
    spawnSync: (file: string, ...rest: unknown[]) => {
      judge(file, listed(rest[0]));
      return Reflect.apply(spawnSync, childProcess, [file, ...rest]);
    },
  });
  syncBuiltinESMExports();

  return (name, helper) => {
    current = name;
    permitted = helper;
    refusals = [];
    return () => refusals;
  };
}

const HELPER = [
  "-e",
  "--eval",
  fileURLToPath(new URL("./unitWorker.ts", import.meta.url)),
];
