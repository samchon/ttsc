import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DirectoryLock } from "ttsc/internal/lock";

/**
 * What a case does to a directory lock in the place of another process.
 *
 * The lock itself writes and moves every record. A case only changes members of
 * a record, so it never repeats the layout of a held generation.
 *
 * @evidence contracts/common.md#principled-implementation The product's own lock acts for the other process, so a case meets only states that a process can leave.
 * @evidence contracts/common.md#clear-and-simple-design One namespace serves the cases of every package that holds such a lock, and each function takes the directory alone.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No function changes the lock under test or a function of Node.
 * @evidence contracts/common.md#meaningful-documentation The prose states whose place a case takes and why no record is written by hand.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The lock owns what the systems do differently.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups the operations; each states its own cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call acts on the present holder.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Each function states what it holds.
 */
export namespace TestDirectoryLock {
  /** A pid that no system gives to a process. */
  export const ABSENT_PID = 0x7fffffff;

  /**
   * The generation that holds the lock, or nothing.
   *
   * @evidence contracts/common.md#principled-implementation The file in the held place names the holder for every contender.
   * @evidence contracts/common.md#clear-and-simple-design One look at one file.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only an absent file means that nobody holds the lock; an unreadable one throws.
   * @evidenceExclude contracts/common.md#meaningful-documentation The summary states both answers.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Node joins and reads the path.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One small read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The holder can change between two looks.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function holder(directory: string): string | undefined {
    const file = path.join(directory, "current", "generation");
    return fs.existsSync(file)
      ? fs.readFileSync(file, "utf8").trim()
      : undefined;
  }

  /**
   * The file whose date shows the last sign of life of the holder.
   *
   * @evidence contracts/common.md#principled-implementation The lock names the file after the generation that shows its signs there.
   * @evidence contracts/common.md#clear-and-simple-design The name follows from the holder.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The function only names a file.
   * @evidenceExclude contracts/common.md#meaningful-documentation The summary states the whole purpose.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Node joins the path.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One small read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The holder can change between two looks.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function sign(directory: string): string {
    return path.join(directory, `holder-${holder(directory)}`);
  }

  /**
   * Change members of the record that names the holder.
   *
   * @evidence contracts/common.md#principled-implementation The record tells a contender whom to ask, so another process, host or process table is one changed member.
   * @evidence contracts/common.md#clear-and-simple-design The given members replace those of the real record, and the others stay.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The record is one that the lock wrote. A free lock throws.
   * @evidenceExclude contracts/common.md#meaningful-documentation The summary states the whole effect.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The record is text.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One small read and one write.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A change is an effect.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function rewrite(
    directory: string,
    members: Record<string, unknown>,
  ): void {
    const file = path.join(directory, "current", "owner.json");
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as object;
    fs.writeFileSync(file, JSON.stringify({ ...record, ...members }));
  }

  /**
   * Take the lock, also from its holder, and return the new generation.
   *
   * @evidence contracts/common.md#principled-implementation The former generation leaves by the same rename with which any contender takes a lock.
   * @evidence contracts/common.md#clear-and-simple-design Recovery and acquisition are the two calls of the lock.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A lock that cannot be moved or taken fails the case.
   * @evidenceExclude contracts/common.md#meaningful-documentation The summary states the effect and the answer.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The lock owns what the systems do differently.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One recovery and one acquisition.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Taking a lock is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor of the new holder stays open until {@link free} or until somebody takes the lock from it.
   */
  export function succeed(directory: string): string {
    const lock = open(directory);
    const former = holder(directory);
    if (former !== undefined) assert.equal(lock.reclaim(former), "retired");
    const lease = lock.acquire();
    if (typeof lease === "string") assert.fail(`the lock is ${lease}`);
    return lease.generation;
  }

  /**
   * Free the lock as its holder does, and remove its directory.
   *
   * @evidence contracts/common.md#principled-implementation The release is the one of the lock, for the generation that holds it now.
   * @evidence contracts/common.md#clear-and-simple-design The end of a lock is one call for a case.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A lock that is free already or stays held fails the case.
   * @evidenceExclude contracts/common.md#meaningful-documentation The summary states the whole effect.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The lock owns what the systems do differently.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One release and one removal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A release is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor of a holder of this process is closed, and no directory stays.
   */
  export function free(directory: string): void {
    const lock = open(directory);
    const generation = holder(directory);
    assert.ok(generation !== undefined, "somebody holds the lock");
    assert.equal(lock.release({ generation }), true);
    lock.remove();
  }
}

/**
 * The lock as another process sees it, which shows no signs of its own. A
 * directory that exists is taken as it is, with or without the file that names
 * its kind. A new one gets that file, which suits every use.
 */
function open(directory: string): DirectoryLock {
  return new DirectoryLock(directory, {
    contention: "report",
    label: "authored lock",
    system: { repeat: () => () => undefined },
    ...(fs.existsSync(directory) ? { unmarked: true } : {}),
  });
}
