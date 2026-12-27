import path from "node:path";

import { compilerIncludeDirectories } from "../../../compiler/internal/input/compilerIncludeDirectories";
import { listCompilerEntries } from "../../../compiler/internal/input/listCompilerEntries";
import { nativeCompilerInputFilesystem } from "../../../compiler/internal/input/nativeCompilerInputFilesystem";
import { walkCompilerDirectories } from "../../../compiler/internal/input/walkCompilerDirectories";
import { readJsoncFile } from "../../../compiler/internal/project/readJsoncFile";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import type { DirectoryReadings } from "./DirectoryReadings";

/**
 * The directories in which a new file can join a project by its `include`
 * patterns, whether or not they hold a member (samchon/ttsc#2615).
 *
 * A Program names the directories of its members only. The first source of a
 * directory without one is announced to nobody unless the directory is watched
 * for the config's sake, as `tsc --watch` does.
 *
 * The caller watches what `next` returns and asks again until nothing is left:
 * a directory created after its parent was read and before the parent was
 * watched announced itself to nothing.
 *
 * @evidence contracts/common.md#principled-implementation The reader and the walk are those the build's recorded observations use, so the watch reaches what the compiler's matcher enters.
 * @evidence contracts/common.md#clear-and-simple-design This owner knows where the patterns reach; the topology watches it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No pattern is matched against a file name; a listing or the host decides about files.
 * @evidence contracts/common.md#meaningful-documentation The prose states why members do not tell these directories and why the caller asks again.
 * @evidence contracts/portability.md#os-neutral-implementation Node's path functions and native physical paths serve every platform.
 * @evidence contracts/performance.md#efficient-algorithms Each directory is listed once, and once more only when it changed since the first listing.
 * @evidence contracts/performance.md#reuse-equivalent-work One instance serves a config as long as it stands; patterns of a project with one base share its walk, and the caller's readings list a directory it read already no second time.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Registration keeps visited paths and the latest batch with its descent rules. The first empty answer releases both. Only bases, named paths and type roots serve later events.
 */
export class IncludedDirectories {
  /** The present directories the patterns start from. */
  public readonly bases: readonly string[];
  /**
   * The files the configs name, and the bases that are no directory: those are
   * missing, or an `include` that names one file.
   */
  public readonly named: readonly string[];
  /** The directories the compiler takes every package of (`types: ["*"]`). */
  public readonly typeRoots: readonly string[];
  /** Whether `found` was returned already. */
  private answered = false;
  private found: Found[] = [];
  private readonly walked = new Set<string>();

  /**
   * Walk every base once.
   *
   * @param projects The projects of the watch.
   * @param passesOver Whether nothing below a directory can be a source, as for
   *   an output. It is not asked where the base itself is such a directory.
   * @param readings Lists the directories of this walk, or has listed them
   *   already.
   */
  public constructor(
    projects: readonly ITtscParsedProjectConfig[],
    passesOver: (directory: string) => boolean,
    readings: DirectoryReadings,
  ) {
    const bases = new Set<string>();
    const named = new Set<string>();
    const typeRoots = new Set<string>();
    for (const project of projects) {
      const declared = compilerIncludeDirectories(
        project.configPaths,
        [],
        (file) => project.configFiles?.get(file) ?? readJsoncFile(file),
        project.rootSelection,
      );
      if (declared === undefined) continue;
      for (const file of declared.files) named.add(file);
      for (const root of declared.typeRoots) typeRoots.add(root);
      for (const { base, recursive } of declared.includes) {
        const outside = !passesOver(base);
        const present = this.walk(
          base,
          recursive
            ? (directory, name) =>
                declared.descends(directory, name) &&
                !(outside && passesOver(path.join(directory, name)))
            : undefined,
          readings,
        );
        (present ? bases : named).add(base);
      }
    }
    this.bases = [...bases];
    this.named = [...named];
    this.typeRoots = [...typeRoots];
  }

  /**
   * The directories not returned before: all of them first, then those that
   * appeared meanwhile.
   *
   * @param readings Tells whether a directory changed since it was read, now
   *   that its watch is open.
   * @returns Each directory with its physical path; empty once all are known.
   * @evidence contracts/common.md#principled-implementation A directory's own time tells whether an entry appeared after it was read.
   * @evidence contracts/common.md#clear-and-simple-design The caller repeats one call.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The window is looked at again instead of being assumed empty.
   * @evidence contracts/common.md#meaningful-documentation The summary and the result state both kinds of answers.
   * @evidence contracts/portability.md#os-neutral-implementation `changedBeforeRead` allows for each filesystem's time granularity.
   * @evidence contracts/performance.md#efficient-algorithms One comparison of a time per directory of the last answer, which the readings remember.
   * @evidence contracts/performance.md#reuse-equivalent-work A directory walked before is not entered again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One entry per visited directory prevents duplicates across batches. The first empty answer ends that registration and clears the history.
   */
  public next(
    readings: DirectoryReadings,
  ): readonly { directory: string; physical: string }[] {
    if (this.answered) {
      const last = this.found;
      this.found = [];
      for (const { descends, directory } of last) {
        if (descends === undefined || !readings.settle(directory)) continue;
        const entries = listCompilerEntries(directory, {
          ...nativeCompilerInputFilesystem,
          readdir: (location) => readings.list(location),
        });
        for (const name of entries?.directories ?? []) {
          const child = path.join(directory, name);
          if (!this.walked.has(child) && descends(directory, name))
            this.walk(child, descends, readings);
        }
      }
    }
    this.answered = true;
    // No parent remains to settle after an empty batch (#3527).
    if (this.found.length === 0) this.walked.clear();
    return this.found;
  }

  /** @returns Whether the base is a directory. */
  private walk(
    base: string,
    descends: Found["descends"],
    readings: DirectoryReadings,
  ): boolean {
    for (let attempt = 1; ; ++attempt)
      try {
        let present = false;
        for (const step of walkCompilerDirectories(base, descends, {
          ...nativeCompilerInputFilesystem,
          // A repeated walk asks the filesystem what is left.
          readdir:
            attempt === 1
              ? (location) => readings.list(location)
              : nativeCompilerInputFilesystem.readdir,
        })) {
          const { directory, entries, physical, returns } = step;
          if (entries === undefined || physical === undefined) continue;
          present ||= directory === base;
          if (this.walked.has(directory)) continue;
          this.walked.add(directory);
          // One that leads back above itself is watched there.
          if (!returns) this.found.push({ descends, directory, physical });
        }
        return present;
      } catch (error) {
        // A base or a link that vanished between its listing and its lookup.
        if (attempt === ATTEMPTS) throw error;
      }
  }
}

type Found = {
  /** Whether the walk enters a child; undefined where it stays. */
  descends: ((directory: string, name: string) => boolean) | undefined;
  directory: string;
  physical: string;
};

/** How often a walk starts again after a directory vanished under it. */
const ATTEMPTS = 3;
