import { type SpawnSyncReturns, spawnSync } from "node:child_process";

import { HostProcessStart } from "../compiler/internal/HostProcessStart";
import { HeldTerminationSignals } from "./HeldTerminationSignals";
import { OwnedSynchronousProcess } from "./OwnedSynchronousProcess";

/**
 * Run a short command whose answer is read through pipes.
 *
 * Such a call returns when the pipes close, not when the command ends. A
 * resident host that another thread starts meanwhile can hold them on Windows
 * for as long as it lives, so the command excludes those starts
 * (`HostProcessStart`). A command that can run long writes to files instead
 * (`spawnSyncResilient`, `spawnGoTool`).
 *
 * @param command The program.
 * @param args Its arguments.
 * @param options Native spawn options and the consumer roots around them.
 * @param start The start operation, `spawnSync` of Node by default.
 * @evidence contracts/common.md#principled-implementation No host starts while the pipe ends exist, so only the command and its own children can hold them.
 * @evidence contracts/common.md#clear-and-simple-design One function starts every command that is read through pipes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The result is the command's own; no timeout stands in for a pipe that stays open.
 * @evidence contracts/common.md#meaningful-documentation Native prose states when the call returns, what it excludes and where a long command goes.
 * @evidence contracts/portability.md#os-neutral-implementation Every system takes the same way, and argv reaches the program without a shell.
 * @evidence contracts/performance.md#efficient-algorithms One atomic exchange beside the command. A host start of another thread waits until the command ends.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A command can have effects, so equal arguments share no result.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The lock and the pipes are released when the command ends or fails to start.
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
  // A child wait keeps a launcher's termination listeners: an interrupt ends
  // the command, and then the listeners clean up.
  return HeldTerminationSignals.whileChildRuns(() =>
    HostProcessStart.exclusively(
      HostProcessStart.lock,
      () =>
        OwnedSynchronousProcess.launch<string | Buffer>(
          command,
          args,
          options,
        ) ?? start(command, args, options),
    ),
  );
}
