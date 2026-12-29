import { spawn } from "node:child_process";

import { HeldTerminationSignals } from "../../system/process/HeldTerminationSignals";
import type { ProcessTree } from "../../system/process/ProcessTree";

/**
 * Everything the ttsx launcher asks of the operating system while it runs a
 * program: starting children, sending and holding signals, ending itself and
 * printing.
 *
 * The launcher decides, and this carries each decision out without one of its
 * own, so every decision can be observed without a process.
 *
 * @evidence contracts/common.md#principled-implementation Each member is one effect of the operating system or of Node, so a caller's decision and its effect stay apart.
 * @evidence contracts/common.md#clear-and-simple-design The members are the calls the launcher makes, on top of those `ProcessTree` makes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts `NATIVE` forwards every call; no success is reported in its place.
 * @evidence contracts/common.md#meaningful-documentation The prose states who decides, and each member what it does.
 * @evidence contracts/portability.md#os-neutral-implementation The platform is a value the callers read, so its rules can be decided on every system.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type and its forwarding value choose no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Effects on processes and streams are not shared.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller of each member owns what it opened.
 */
export interface LauncherSystem extends ProcessTree.System {
  /**
   * Listen to a termination signal until the returned function is called.
   *
   * @evidenceExclude contracts/common.md#principled-implementation A signature; `HeldTerminationSignals` owns the hold.
   * @evidence contracts/common.md#clear-and-simple-design The shape of `HeldTerminationSignals.hold`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Releasing removes only this listener.
   * @evidence contracts/common.md#meaningful-documentation States how long the hold lasts.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller names signals its platform has.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A signature.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signature.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned function releases the listener.
   */
  hold(signal: NodeJS.Signals, listener: () => void): () => void;

  /**
   * End the launcher at once with `code`.
   *
   * @evidenceExclude contracts/common.md#principled-implementation A signature; Node owns the exit.
   * @evidence contracts/common.md#clear-and-simple-design The shape of Node's own `process.exit`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the launcher itself is ended.
   * @evidence contracts/common.md#meaningful-documentation States what ends.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Exit codes are the same on every host.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A signature.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signature.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It holds nothing.
   */
  exit(code: number): void;

  /**
   * Print to one of the launcher's own streams.
   *
   * @evidenceExclude contracts/common.md#principled-implementation A signature; Node owns the stream.
   * @evidence contracts/common.md#clear-and-simple-design One call for both streams.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The text is printed as given.
   * @evidence contracts/common.md#meaningful-documentation States the destination.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Text is written unchanged.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A signature.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signature.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Node owns the stream.
   */
  print(stream: "stderr" | "stdout", text: string): void;
}

export namespace LauncherSystem {
  /** This process and its host. */
  export const NATIVE: LauncherSystem = {
    platform: process.platform,
    spawn: (command, args, options) => spawn(command, args, options),
    kill: (pid, signal) => {
      process.kill(pid, signal);
    },
    hold: (signal, listener) => HeldTerminationSignals.hold(signal, listener),
    exit: (code) => {
      process.exit(code);
    },
    print: (stream, text) => {
      process[stream].write(text);
    },
  };
}
