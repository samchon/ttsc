import fs from "node:fs";
import path from "node:path";

import { createProjectTempDirectory } from "../../../internal/createProjectTempDirectory";

/**
 * One watch session's private upstream build-info files and transform plans, in
 * a directory it allocates under the OS temporary root on first use.
 *
 * Every watch process owns its own, so several watches over the same sources
 * never share compiler state, and the project and its cache stay untouched
 * (#1866). Allocation failure leaves the check non-incremental.
 *
 * A cleaner of the temporary root can remove the directory while a watch waits,
 * so each use looks whether it still stands. The next one then starts without
 * the lost state in a new directory (samchon/ttsc#2508).
 *
 * The files outlive a reload: upstream reads its build info against the
 * compiler version, the options and every file's hash, as `tsc --incremental`
 * does when its configuration changes, so an edited tsconfig, lint config or
 * plugin re-checks only what moved.
 *
 * @evidence contracts/common.md#principled-implementation One allocation serves the session while it stands, and only the directory whose identity was captured there is ever written to or removed.
 * @evidence contracts/common.md#clear-and-simple-design The class owns the directory's whole life; the session decides when a file is used, stale or no longer needed.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed allocation returns no path instead of a path inside the project.
 * @evidence contracts/common.md#meaningful-documentation The prose states who owns the directory, what an allocation failure means and why a reload keeps the files.
 * @evidence contracts/portability.md#os-neutral-implementation Placement belongs to createProjectTempDirectory, and native device and file numbers identify the directory.
 * @evidence contracts/performance.md#efficient-algorithms Every call after the first costs one stat and joins one path.
 * @evidence contracts/performance.md#reuse-equivalent-work The compiler's own incremental state serves every later cycle of the session.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Release removes the directory; a killed process leaves it to the owned temporary directories' collection.
 */
export class WatchBuildInfo {
  private owned: { directory: string; ownership: fs.Stats } | undefined;

  /**
   * The path of one file, or undefined without a private directory.
   *
   * @param projectRoot The project the directory must lie outside of.
   * @param additionalProjectRoots Further roots it must lie outside of.
   * @evidence contracts/common.md#principled-implementation The first call allocates outside every given root, and later ones name the same directory until it is gone or replaced.
   * @evidence contracts/common.md#clear-and-simple-design One call answers the path for every file.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The file itself is left for its owner to write.
   * @evidence contracts/common.md#meaningful-documentation The summary states when no path is returned.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The class's temporary directory owner selects the place.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One allocation, then one stat and one join.
   * @evidence contracts/performance.md#reuse-equivalent-work The allocated directory answers every later call while it stands.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The class states the release.
   */
  public file(
    projectRoot: string,
    additionalProjectRoots: readonly string[],
    name: WatchBuildInfo.Name,
  ): string | undefined {
    if (!this.stands()) {
      this.owned = undefined;
      try {
        const directory = createProjectTempDirectory(
          "ttsc-watch-check-",
          projectRoot,
          additionalProjectRoots,
        );
        this.owned = { directory, ownership: fs.lstatSync(directory) };
        if (process.env.TTSC_WATCH_DEBUG_INPUTS)
          process.stdout.write(
            `[ttsc:debug] incremental check state ${JSON.stringify(directory)}\n`,
          );
      } catch {
        return undefined;
      }
    }
    return path.join(this.owned!.directory, name);
  }

  /** Whether the directory at the remembered path is still the session's own. */
  private stands(): boolean {
    if (this.owned === undefined) return false;
    const { directory, ownership } = this.owned;
    try {
      const current = fs.lstatSync(directory);
      return (
        current.isDirectory() &&
        current.dev === ownership.dev &&
        current.ino === ownership.ino
      );
    } catch {
      return false;
    }
  }

  /**
   * Remove one file, whose state no longer describes the outputs, if any.
   *
   * @evidence contracts/common.md#principled-implementation Only the named file of the session's own directory goes, so the other lane keeps its state.
   * @evidence contracts/common.md#clear-and-simple-design One removal by name.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure other than absence propagates.
   * @evidence contracts/common.md#meaningful-documentation The summary states why a file is removed.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Node removes one joined path.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One stat and one removal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The call ends a reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The class states the release.
   */
  public discard(name: WatchBuildInfo.Name): void {
    if (this.stands())
      fs.rmSync(path.join(this.owned!.directory, name), { force: true });
  }

  /**
   * Remove the directory if it is still the one this session made.
   *
   * @evidence contracts/common.md#principled-implementation A link or another directory under the same name is not this session's and stays.
   * @evidence contracts/common.md#clear-and-simple-design One comparison of the captured identity guards one removal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The name alone never authorizes the removal.
   * @evidence contracts/common.md#meaningful-documentation The summary states the condition.
   * @evidence contracts/portability.md#os-neutral-implementation Device and file numbers and the link flag come from lstat on every host.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One stat and one removal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A later use allocates a new directory.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Ownership ends with the call, whether or not the directory still stands.
   */
  public release(): void {
    const owned = this.stands() ? this.owned : undefined;
    this.owned = undefined;
    if (owned === undefined) return;
    try {
      fs.rmSync(owned.directory, { recursive: true, force: true });
    } catch {
      // A later process collects what could not be removed.
    }
  }
}

export namespace WatchBuildInfo {
  /**
   * The state of an analysis check, that of an emit, which never mix, and the
   * plan a resident transform host reads for each emit, one for each chain.
   *
   * @evidence contracts/common.md#principled-implementation Upstream options differ between a check and an emit, so each has its own file.
   * @evidence contracts/common.md#clear-and-simple-design Two literals and one pattern name every file of the directory.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No other name is accepted.
   * @evidence contracts/common.md#meaningful-documentation The summary states what each name is for.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The type executes nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type executes nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type executes nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type holds nothing.
   */
  export type Name =
    | "check.tsbuildinfo"
    | "emit.tsbuildinfo"
    | `plan-${string}.json`;
}
