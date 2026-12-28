import { threadId } from "node:worker_threads";

/**
 * The names of the clock probes: the files that
 * `refreshFilesystemClockReference` writes, and the directory that holds them
 * in an installation.
 *
 * @evidence contracts/common.md#principled-implementation The writer, the removal and the filter of watch events all name one file, so they take the name from one place.
 * @evidence contracts/common.md#clear-and-simple-design The namespace holds names alone. Minting, removing and comparing stamps keep their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No other name of the private directory passes for a probe.
 * @evidence contracts/common.md#meaningful-documentation Each member states where its name is used.
 * @evidence contracts/portability.md#os-neutral-implementation The names use characters that every filesystem admits.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups constants and two constant-cost questions.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Names coordinate no work.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Constants hold no resource.
 */
export namespace ClockProbe {
  /** The probe in a directory that one generation or one process owns. */
  export const FILE = "clock-reference";

  /**
   * How the probe directory in an installation starts. The name of the process
   * that owns it follows (`ProcessIdentity.name`).
   */
  export const DIRECTORY_PREFIX = "ttsc-clock-";

  /**
   * The probe of this thread in a directory that all threads of the process
   * share. One thread that removed the probe of another would withdraw its
   * reference.
   *
   * @evidence contracts/common.md#principled-implementation Node numbers the threads of a process, so no two of them share a probe.
   * @evidence contracts/common.md#clear-and-simple-design One expression over the name of the probe.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The thread is named instead of being told apart by time.
   * @evidence contracts/common.md#meaningful-documentation The prose states what sharing one probe would cost.
   * @evidence contracts/portability.md#os-neutral-implementation The name ends in a decimal number on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms It joins two short texts.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work It coordinates no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function ofThread(): string {
    return `${FILE}-${threadId}`;
  }

  /**
   * Whether a watch event names a clock probe or its directory in an
   * installation's private directory (`projectClockDirectory`).
   *
   * A recursive watch on the project root hears each probe write. Classifying
   * it would cost native identity checks on every delivery, could withdraw a
   * tracker's authority, and would make an observer recheck inputs whose check
   * writes again, as ttsc's own cache writes once did (samchon/ttsc#1952). No
   * compiler input can lie there.
   *
   * @param file Absolute or relative event path in either separator grammar.
   * @evidence contracts/common.md#principled-implementation The private layout and the probe prefix belong to this adapter, so a name below them identifies its own write without asking the filesystem.
   * @evidence contracts/common.md#clear-and-simple-design One lexical test serves trackers and observers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Other names in the private directory, compiler scratch among them, are still classified.
   * @evidence contracts/common.md#meaningful-documentation The comment states what hearing the probe would cost.
   * @evidence contracts/portability.md#os-neutral-implementation Both separators are accepted, and the layout's names are compared as this adapter creates them.
   * @evidence contracts/performance.md#efficient-algorithms One anchored pattern over the event's path text, without filesystem access.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A constant-cost text test has nothing to share.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained or acquired.
   */
  export function isPath(file: string): boolean {
    return PATH.test(file);
  }

  const PATH = new RegExp(
    String.raw`[\\/]\.cache[\\/]ttsc[\\/]temp[\\/]${DIRECTORY_PREFIX}\d+(?:-[0-9a-f]+)*(?:[\\/]${FILE}[^\\/]*)?$`,
  );
}
