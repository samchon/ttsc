import { type SpawnSyncReturns, spawnSync } from "node:child_process";

import { HostProcessStart } from "../compiler/internal/HostProcessStart";
import { CommandDeadlineError } from "./CommandDeadlineError";
import { HeldTerminationSignals } from "./HeldTerminationSignals";
import { OwnedSynchronousProcess } from "./OwnedSynchronousProcess";

/**
 * Ask a program a short question and read its answer through pipes.
 *
 * Such a call returns when the pipes close, not when the command ends. A
 * resident host that another thread starts meanwhile can hold them on Windows
 * for as long as it lives, so the command excludes those starts
 * (`HostProcessStart`). Every other synchronous command writes to files
 * (`spawnSyncResilient`, `spawnGoTool`), and so does one that can take long,
 * such as a download or a package listing.
 *
 * The hosts of a watch wait for the command, so it has two minutes unless
 * `options` says otherwise. It is killed then and its pipes are given up,
 * whoever else holds them, and the call throws.
 *
 * @param command The program.
 * @param args Its arguments.
 * @param options Native spawn options and the consumer roots around them.
 * @param start The start operation, `spawnSync` of Node by default.
 * @throws {CommandDeadlineError} The command did not answer in time.
 * @evidence contracts/common.md#principled-implementation No host starts while the pipe ends exist, so only the command and its own children can hold them.
 * @evidence contracts/common.md#clear-and-simple-design One function starts every command that is read through pipes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The deadline bounds a command that hangs and stands in for no answer: the error names the command and its limit.
 * @evidence contracts/common.md#meaningful-documentation Native prose states when the call returns, what it excludes, how long a command has and where the other commands write.
 * @evidence contracts/portability.md#os-neutral-implementation Every system takes the same way, argv reaches the program without a shell, and the signal of the deadline cannot be ignored.
 * @evidence contracts/performance.md#efficient-algorithms One atomic exchange beside the command. A host start of another thread waits until the command ends.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A command can have effects, so equal arguments share no result.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The lock and the pipes are released when the command ends, fails to start or reaches its deadline.
 */
export function spawnSyncPiped(
  command: string,
  args: readonly string[],
  options: OwnedSynchronousProcess.CommandOptions & { encoding: "utf8" },
  start?: typeof spawnSync,
): SpawnSyncReturns<string>;
export function spawnSyncPiped(
  command: string,
  args: readonly string[],
  options: OwnedSynchronousProcess.CommandOptions & { encoding?: undefined },
  start?: typeof spawnSync,
): SpawnSyncReturns<Buffer>;
export function spawnSyncPiped(
  command: string,
  args: readonly string[],
  options: OwnedSynchronousProcess.CommandOptions,
  start: typeof spawnSync = spawnSync,
): SpawnSyncReturns<string | Buffer> {
  const bounded: OwnedSynchronousProcess.CommandOptions = {
    killSignal: "SIGKILL",
    timeout: COMMAND_DEADLINE_MS,
    ...options,
  };
  // A child wait keeps a launcher's termination listeners: an interrupt ends
  // the command, and then the listeners clean up.
  const result = HeldTerminationSignals.whileChildRuns(() =>
    HostProcessStart.exclusively(
      HostProcessStart.lock,
      () =>
        OwnedSynchronousProcess.launch<string | Buffer>(
          command,
          args,
          bounded,
        ) ?? start(command, args, bounded),
    ),
  );
  CommandDeadlineError.check(command, bounded.timeout, result.error);
  return result;
}

const COMMAND_DEADLINE_MS = 120_000;
