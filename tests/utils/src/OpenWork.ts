import { createRequire } from "node:module";

/**
 * Names in the log what a test process still waits for, so a hang tells its
 * case and its command before anybody cancels the run.
 *
 * It limits nothing. The runtime is a CommonJS module because the process
 * adapters of `E2eProcessTrace` record their commands in it too.
 *
 * @evidence contracts/common.md#principled-implementation Each owner records its own wait and ends the record when the wait settles; no output is parsed.
 * @evidence contracts/common.md#clear-and-simple-design One typed facade of one runtime, which cases, waits and commands share.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The lines end, retry and extend nothing; a hang stays a hang.
 * @evidence contracts/common.md#meaningful-documentation States the purpose, the missing limit and why the runtime is CommonJS.
 * @evidence contracts/portability.md#os-neutral-implementation A Node worker writes to descriptor 2 on every system.
 * @evidence contracts/performance.md#efficient-algorithms A record costs two messages, and the worker looks at the open ones every ten seconds.
 * @evidence contracts/performance.md#reuse-equivalent-work Node loads the runtime once, so every caller shares one thread.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A settled wait is forgotten, and the thread keeps no process alive.
 */
export namespace OpenWork {
  const runtime = createRequire(import.meta.url)(
    "./internal/OpenWorkRuntime.cjs",
  ) as Runtime;

  /** Start to name open work. Without this call `begin` records nothing. */
  export const start: () => void = runtime.start;

  /** Record one wait under a label, and return the function that ends it. */
  export const begin: (label: string) => () => void = runtime.begin;

  /** Name a command by the arguments of its `node:child_process` call. */
  export const command: (args: readonly unknown[]) => string = runtime.command;

  /** Decides which open work is named when; the thread supplies the time. */
  export const Log: new () => ILog = runtime.Log;

  /**
   * The open work of one process.
   *
   * @evidence contracts/common.md#principled-implementation The caller passes the time, so what is named follows from the messages alone.
   * @evidence contracts/common.md#clear-and-simple-design One operation takes a message and one answers the lines.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The type hides no missing method of the runtime class; its unit calls both.
   * @evidence contracts/common.md#meaningful-documentation Each member states its input and its answer.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The type touches no system.
   * @evidence contracts/performance.md#efficient-algorithms One answer visits each open piece of work once.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every answer depends on the time of its call.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The end of a wait removes its record.
   */
  export interface ILog {
    /**
     * Record a wait, or end it by a message without a label.
     *
     * The time is in milliseconds, on the clock that `lines` is asked with.
     *
     * @evidence contracts/common.md#principled-implementation The numbers of the waits are distinct in one process, so an end meets the record of its own wait alone.
     * @evidence contracts/common.md#clear-and-simple-design The message is the one the thread receives, so nothing translates it.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The caller supplies the time, which no unit has to replace in the runtime.
     * @evidence contracts/common.md#meaningful-documentation States what a missing label means and the unit and clock of the time.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation A message holds a number and a text; no path or process is touched.
     * @evidence contracts/performance.md#efficient-algorithms One keyed insertion or removal per message, whatever the number of open waits.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every message is an effect of its own wait.
     * @evidence contracts/performance.md#bound-retention-and-release-resources A record lives from its wait to its end, so the open waits bound them.
     */
    accept(message: { id: number; label?: string }, now: number): void;

    /**
     * The lines that are due at a time in milliseconds, the oldest wait first.
     *
     * Answering moves a named wait to twice its age, so it is not idempotent.
     *
     * @evidence contracts/common.md#principled-implementation A wait is due after two minutes and then whenever its age has doubled since its last line.
     * @evidence contracts/common.md#clear-and-simple-design The answer is the text to write; the thread adds no decision.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A line reports a wait and neither ends nor extends it.
     * @evidence contracts/common.md#meaningful-documentation States the unit, the order and the effect of an answer.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The answer is text; the thread that writes it owns the descriptor.
     * @evidence contracts/performance.md#efficient-algorithms One pass over the open waits. The doubling bounds the lines of a wait by the logarithm of its age.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every answer depends on the time of its call.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources An answer keeps nothing; `accept` owns the records.
     */
    lines(now: number): string[];
  }
}

type Runtime = Pick<typeof OpenWork, "begin" | "command" | "Log" | "start">;
