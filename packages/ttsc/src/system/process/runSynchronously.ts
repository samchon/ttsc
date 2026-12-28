import { type SpawnSyncReturns, spawnSync } from "node:child_process";

import { HostProcessStart } from "../../compiler/internal/HostProcessStart";
import { CommandDeadlineError } from "../../internal/CommandDeadlineError";
import { E2ETrace } from "../../internal/E2ETrace";
import { HeldTerminationSignals } from "../../internal/HeldTerminationSignals";
import { OwnedSynchronousProcess } from "../../internal/OwnedSynchronousProcess";
import { isSpawnSyncFdExhaustion } from "../../internal/isSpawnSyncFdExhaustion";
import { spawnSyncWithLowDescriptors } from "../../internal/spawnSyncWithLowDescriptors";

/**
 * Run a command and block this thread until it has ended.
 *
 * The caller says where the output goes. The command gets no input, except with
 * `inherit`.
 *
 * - `pipes` is for a short question. Such a call returns when the pipes close, not
 *   when the command ends. A resident host that another thread starts meanwhile
 *   can hold them on Windows for as long as it lives, so the command excludes
 *   those starts (`HostProcessStart`). A long command may use pipes only where no
 *   other thread starts hosts (`HostProcessStart.shared`). The output has no
 *   limit.
 * - Files are for a command that can take long, such as a build, a download or a
 *   listing. The caller reads them afterwards.
 * - `inherit` gives the command the terminal of this process.
 *
 * Darwin refuses a start whose descriptors are numbered at or above its limit,
 * as in a process with many watchers. A command that writes to files is then
 * started once more through a Node process that opens them itself. Pipes have
 * no such way, and their caller can repeat the command with files.
 *
 * An interrupt ends the command, and then the termination listeners of this
 * process clean up. Inside a task with an owner (`OwnedSynchronousProcess`) the
 * owner runs the command.
 *
 * @param command The program. No shell reads it.
 * @param args Its arguments.
 * @param options Where the output goes, how long the command may take, and the
 *   options of its start.
 * @param system The system below, the running one by default.
 * @throws {CommandDeadlineError} The command did not end in time. Every other
 *   failure is a result.
 * @evidence contracts/common.md#principled-implementation Only the caller knows whether a command is a short question, so it states the output and the deadline, and the exclusions follow from the output.
 * @evidence contracts/common.md#clear-and-simple-design Every synchronous command goes through one function, and the broker of the second start is separate.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A deadline is an error with its command and limit, because callers read a failed command as an answer. The second start answers only the refusal that it can cure.
 * @evidence contracts/common.md#meaningful-documentation The prose states each kind of output with its use, the second start, the interrupt and the owner.
 * @evidence contracts/portability.md#os-neutral-implementation Arguments reach the program without a shell. The signal of the deadline cannot be ignored, and Windows has no descriptor limit to work around.
 * @evidence contracts/performance.md#efficient-algorithms One start, or three after a refused one. A question adds one atomic exchange, and a host start of another thread waits until it ends.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A command can have effects, so equal arguments share no result.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The lock and the pipes are released when the command ends, fails to start or reaches its deadline. Files belong to the caller. The output of a question is held without a limit.
 */
export function runSynchronously(
  command: string,
  args: readonly string[],
  options: runSynchronously.Options & { output: "pipes"; encoding: "utf8" },
  system?: runSynchronously.System,
): SpawnSyncReturns<string>;
export function runSynchronously(
  command: string,
  args: readonly string[],
  options: runSynchronously.Options & { output: "pipes"; encoding?: undefined },
  system?: runSynchronously.System,
): SpawnSyncReturns<Buffer>;
export function runSynchronously(
  command: string,
  args: readonly string[],
  options: runSynchronously.Options,
  system?: runSynchronously.System,
): runSynchronously.Result;
export function runSynchronously(
  command: string,
  args: readonly string[],
  options: runSynchronously.Options,
  system: runSynchronously.System = {},
): SpawnSyncReturns<string | Buffer> {
  const { deadlineMs, origin, output, ...given } = options;
  const { platform = process.platform, start = spawnSync } = system;
  const request: OwnedSynchronousProcess.CommandOptions = {
    ...given,
    shell: false,
    ...(output === "pipes"
      ? { maxBuffer: Infinity, stdio: ["ignore", "pipe", "pipe"] }
      : output === "inherit"
        ? { stdio: "inherit" }
        : { stdio: ["ignore", output.stdoutFd, output.stderrFd] }),
    ...(deadlineMs === "none"
      ? {}
      : { killSignal: "SIGKILL", timeout: deadlineMs }),
  };
  const run = (): SpawnSyncReturns<string | Buffer> =>
    OwnedSynchronousProcess.launch<string | Buffer>(command, args, request) ??
    start(command, args, request);
  const trace = E2ETrace.begin(command, args, request, origin);
  let result = HeldTerminationSignals.whileChildRuns(() =>
    output === "pipes"
      ? HostProcessStart.exclusively(HostProcessStart.lock, run)
      : run(),
  );
  E2ETrace.result(trace, result);
  if (
    typeof output === "object" &&
    platform !== "win32" &&
    isSpawnSyncFdExhaustion(result.error)
  )
    result = spawnSyncWithLowDescriptors(command, args, request, {
      stderr: output.stderrPath,
      stdout: output.stdoutPath,
    });
  if (deadlineMs !== "none")
    CommandDeadlineError.check(command, deadlineMs, result.error);
  return result;
}

export namespace runSynchronously {
  /**
   * What a caller decides about its command.
   *
   * @evidence contracts/common.md#principled-implementation The two members that have no safe default are required, so no caller leaves them out by accident.
   * @evidence contracts/common.md#clear-and-simple-design The options of Node that follow from these are left out of the type.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states what it decides.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A type runs nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type runs nothing.
   */
  export interface Options extends Omit<
    OwnedSynchronousProcess.CommandOptions,
    | "encoding"
    | "input"
    | "killSignal"
    | "maxBuffer"
    | "shell"
    | "stdio"
    | "timeout"
  > {
    /** Where the output goes. */
    output: "pipes" | "inherit" | Files;

    /**
     * Milliseconds until the command is killed. `none` is for work without an
     * honest limit, such as a build or a download. The call says why.
     */
    deadlineMs: number | "none";

    /** How a trace names the kind of command. */
    origin: string;

    /** Text instead of bytes, for `pipes`. */
    encoding?: "utf8";
  }

  /**
   * Open files for the output. Both streams may share one. The path serves a
   * second start, whose process opens the file itself.
   *
   * @evidence contracts/common.md#principled-implementation The descriptor and the path name one file, so the output is in the same place after either start.
   * @evidence contracts/common.md#clear-and-simple-design The members are those of `CapturedProcessOutput`, so a capture is passed as it is.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation The use of the path beside the descriptor is stated.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A type runs nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller opens and closes the files.
   */
  export interface Files {
    stdoutFd: number;
    stdoutPath: string;
    stderrFd: number;
    stderrPath: string;
  }

  /** How the command ended. */
  export type Result = Pick<
    SpawnSyncReturns<string | Buffer>,
    "error" | "pid" | "signal" | "status"
  >;

  /**
   * The system below, for a test that starts nothing.
   *
   * @evidence contracts/common.md#principled-implementation The two members are all that the function asks of the system itself.
   * @evidence contracts/common.md#clear-and-simple-design A caller in the product passes neither.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states its default.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A type runs nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type runs nothing.
   */
  export interface System {
    /** The running system by default. */
    platform?: NodeJS.Platform;

    /** `spawnSync` of Node by default. */
    start?: (
      command: string,
      args: readonly string[],
      options: OwnedSynchronousProcess.CommandOptions,
    ) => SpawnSyncReturns<string | Buffer>;
  }
}
