import fs from "node:fs";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { ProcessIdentity } from "../system/process/ProcessIdentity";
import { RenewedClaim } from "./RenewedClaim";
import { createCanonicalTempDirectory } from "./createCanonicalTempDirectory";

/**
 * Temporary directories whose name tells which process owns them.
 *
 * Every owner removes its directory when it is done, but a killed process
 * removes nothing. The name `<prefix>p<pid>-<table>-[<start>-]XXXXXX` holds the
 * owner's `ProcessIdentity.name`, so a later process can tell which directories
 * nobody owns any more without opening them. A process without a named table
 * keeps the plain prefix, and nobody collects its directories.
 *
 * A pid of another process table cannot be asked. A Linux machine has a new
 * table after every boot, and so has every container, so what a power loss or a
 * removed container left would stay for good. The owner therefore renews its
 * directory's modification time once a day, and a directory of another table
 * ends after a month without a renewal ({@link RenewedClaim}).
 *
 * @evidence contracts/common.md#principled-implementation The owner's identity is part of the one name `mkdtemp` creates, so no moment exists in which the directory is there and its owner is unknown.
 * @evidence contracts/common.md#clear-and-simple-design One namespace writes the name, reads it back and removes what it names; placement stays with its callers and allocation with the canonical creator.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A directory without an owner in its name is never judged by its age or prefix, and age never ends an owner that can be asked.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the owner is in the name, its layout and which directories stay out.
 * @evidence contracts/portability.md#os-neutral-implementation The name uses letters, digits and hyphens only, and the identity owns the platform differences.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups its operations; each states its own cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every caller needs a directory of its own.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The directories of killed processes last until a later run instead of for good.
 */
export namespace OwnedTempDirectory {
  /**
   * Create a directory below `parent` that names this process as its owner. The
   * first call of a process for each parent also collects what killed ones left
   * there. A worker thread leaves that to the main thread of this or of another
   * process, because each thread would otherwise repeat it.
   *
   * @param prefix A basename that starts with `ttsc-` or `ttsx-` and ends with
   *   a hyphen.
   * @param parent An existing directory.
   * @returns The physical path, which the caller removes.
   * @evidence contracts/common.md#principled-implementation The directory is created before the collection, so a failed collection cannot cost the caller its directory.
   * @evidence contracts/common.md#clear-and-simple-design One call replaces the canonical creator wherever a directory outlives a kill.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Allocation errors reach the caller unchanged.
   * @evidence contracts/common.md#meaningful-documentation The prose states the added collection, its thread and the caller's duty.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The canonical creator and the identity own the platform interfaces.
   * @evidence contracts/performance.md#efficient-algorithms One allocation, and one collection of each parent in a process's lifetime.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each caller needs a directory of its own.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the directory and releases or forgets its renewal claim when done. At most 64 collected parent paths are retained per process.
   */
  export function create(prefix: string, parent: string): string {
    const owned = ProcessIdentity.of().scope !== undefined;
    const directory = createCanonicalTempDirectory(
      owned ? `${prefix}p${ProcessIdentity.name()}-` : prefix,
      parent,
    );
    if (owned) RenewedClaim.add(directory);
    const physicalParent = path.dirname(directory);
    if (isMainThread && !collected.has(physicalParent)) {
      collected.add(physicalParent);
      if (collected.size > MAX_COLLECTED_PARENTS)
        collected.delete(collected.values().next().value!);
      collect(physicalParent);
    }
    return directory;
  }

  /**
   * Drop the renewal claim of a directory this process created without removing
   * it from the filesystem, for callers that remove the directory themselves
   * with a custom identity check or non-recursive removal.
   *
   * @param directory A directory {@link create} gave this process.
   * @evidence contracts/common.md#principled-implementation Deregistering stops further renewal once the caller has finished with the directory, so it neither retains memory nor disguises an abandoned leftover as live.
   * @evidence contracts/common.md#clear-and-simple-design One call delegates directly to `RenewedClaim.remove`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Touches no filesystem entry; callers retain full control over removal safety.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to call `forget` instead of `release`.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure map deregistration without OS I/O.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time claim removal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Deregistration is an ownership effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Frees the claim entry and lets the shared renewal timer stop when empty.
   */
  export function forget(directory: string): void {
    RenewedClaim.remove(directory);
  }

  /**
   * Remove a directory of this process whose results were read, or leave it to
   * {@link collect} of a later process, and drop its renewal claim.
   *
   * On Windows another program that reads a file there, such as a virus
   * scanner, refuses the removal. The work itself has ended by then, so the
   * refusal neither fails it nor replaces its own error (samchon/ttsc#3981).
   * Pass `{ recursive: false }` when only an empty directory may be removed so
   * foreign files inside it are never deleted.
   *
   * @param directory A directory {@link create} gave this process.
   * @param options Set `recursive: false` to use non-recursive `rmdirSync`.
   * @evidence contracts/common.md#principled-implementation The results no longer depend on the directory; dropping the renewal claim prevents retention and lets a later process collect a refused leftover.
   * @evidence contracts/common.md#clear-and-simple-design One removal answers nothing, so a `finally` block needs no rule of its own.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a removal whose failure changes no result goes through here. Non-recursive mode never deletes foreign children. An owner that must report a refusal removes its directory itself and calls `forget`.
   * @evidence contracts/common.md#meaningful-documentation The prose names the refusal, non-recursive mode, claim removal and why no error follows.
   * @evidence contracts/portability.md#os-neutral-implementation Every refusal of the system has the same answer, whatever its code is.
   * @evidence contracts/performance.md#efficient-algorithms One removal without a retry or wait, plus constant-time claim deregistration.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each directory is removed once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Releases the renewal claim immediately; what a refusal leaves lasts until a later process collects the parent.
   */
  export function release(
    directory: string,
    options?: { recursive?: boolean },
  ): void {
    RenewedClaim.remove(directory);
    try {
      if (options?.recursive === false) fs.rmdirSync(directory);
      else fs.rmSync(directory, { force: true, recursive: true });
    } catch {
      // Left for a later process.
    }
  }

  /**
   * Remove the directories in `parent` whose owner has provably ended, and
   * those of another process table that nobody renewed for a month and within
   * two days after an earlier pass found that out ({@link RenewedClaim}).
   *
   * One that is younger than ten minutes stays, because a child of the killed
   * process may still finish its work there. Whatever cannot be removed is left
   * to a later process.
   *
   * @param parent A physical directory.
   * @param limit The most directories one call removes.
   * @param account The account whose directories may go, `undefined` where
   *   accounts have no ids.
   * @evidence contracts/common.md#principled-implementation Within this process table only the certain absence of the owner selects a directory. For another table the unanswered suspicion of a silent owner does (`RenewedClaim.abandoned`).
   * @evidence contracts/common.md#clear-and-simple-design One pass checks the name, the directory and its owner. `ProcessIdentity.gone` reads the owner, and this pass only decides about one of another table.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts For an owner that can be asked, age only delays a removal and never decides one.
   * @evidence contracts/common.md#meaningful-documentation The prose states what stays and why.
   * @evidence contracts/portability.md#os-neutral-implementation A link, a junction and, where accounts have ids, a directory of another account are never entered.
   * @evidence contracts/performance.md#efficient-algorithms One listing, one name match for each entry and one stat for each name with an owner. Only a directory that is old enough costs a probe of its owner. The removals end at the limit or after a second.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Liveness and the listing are current observations.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The pass keeps no handle and no state.
   */
  export function collect(
    parent: string,
    limit: number = 16,
    account: number | undefined = process.getuid?.(),
  ): void {
    if (ProcessIdentity.of().scope === undefined) return;
    let names: string[];
    try {
      names = fs.readdirSync(parent);
    } catch {
      return;
    }
    const deadline = performance.now() + TIME_LIMIT_MS;
    let removed = 0;
    for (const name of names) {
      const owner = OWNED.exec(name)?.[1];
      if (owner === undefined) continue;
      const directory = path.join(parent, name);
      try {
        const stats = fs.lstatSync(directory);
        if (
          !stats.isDirectory() ||
          Date.now() - stats.mtimeMs < SETTLED_AGE_MS ||
          (account !== undefined && stats.uid !== account) ||
          // Last, because the first answer of a claim marks the directory.
          !ProcessIdentity.gone(owner, () => RenewedClaim.abandoned(directory))
        )
          continue;
        fs.rmSync(directory, { force: true, recursive: true });
      } catch {
        // Left for a later process.
        continue;
      }
      if (++removed >= limit || performance.now() > deadline) return;
    }
  }
}

/**
 * The name {@link OwnedTempDirectory.create} gives, with the owner's
 * `ProcessIdentity.name` in it. Node ends it with six letters and digits. The
 * Go hosts name their directories alike
 * (`configloaderscratch.CreateOwnedTempDir`), and Go ends them with a number of
 * up to ten digits.
 */
const OWNED =
  /^\.?tts[cx]-(?:.*-)?p([1-9]\d*-[0-9a-f]{8}(?:-\d+)?)-[0-9A-Za-z]{1,10}$/;

/** How long a child of a killed process may still use the directory. */
const SETTLED_AGE_MS = 10 * 60 * 1000;

/** The time after which one collection starts no further removal. */
const TIME_LIMIT_MS = 1000;

/** Maximum parent directories remembered as collected in one process. */
const MAX_COLLECTED_PARENTS = 64;

/** The physical parents this process has collected. */
const collected = new Set<string>();
