import fs from "node:fs";
import path from "node:path";

import { OwnedTempDirectory } from "../../../internal/OwnedTempDirectory";
import { createProjectTempDirectory } from "../../../internal/createProjectTempDirectory";

/**
 * One watch session's private upstream build-info files and transform plans.
 * The session allocates their directory on first use.
 *
 * Several watches over the same sources never share compiler state (#1866). The
 * allocator can use the project's private installation cache when no system
 * temporary directory qualifies. Allocation failure disables private
 * incremental state.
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
 * @evidence contracts/performance.md#efficient-algorithms Opening an existing path costs one stat and a join. Discarding unused emit state takes no filesystem call.
 * @evidence contracts/performance.md#reuse-equivalent-work A reload keeps the compiler's state. A different writer invalidates the previous emit before it can change the outputs.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Release removes the directory; a killed process leaves it to the owned temporary directories' collection.
 */
export class WatchBuildInfo {
  private owned:
    | { directory: string; ownership: fs.BigIntStats; emit: boolean }
    | undefined;

  /**
   * The path of one file, or undefined without a private directory. Request the
   * emit file only for an incremental command. A later writer has to discard it
   * even when that command failed (#3533).
   *
   * @param projectRoot The project the system temporary directory must avoid.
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
      if (this.owned !== undefined)
        OwnedTempDirectory.forget(this.owned.directory);
      this.owned = undefined;
      let directory: string | undefined;
      try {
        directory = createProjectTempDirectory(
          "ttsc-watch-check-",
          projectRoot,
          additionalProjectRoots,
        );
        this.owned = {
          directory,
          ownership: fs.lstatSync(directory, { bigint: true }),
          emit: false,
        };
        if (process.env.TTSC_WATCH_DEBUG_INPUTS)
          process.stdout.write(
            `[ttsc:debug] incremental check state ${JSON.stringify(directory)}\n`,
          );
      } catch {
        if (directory !== undefined) OwnedTempDirectory.release(directory);
        return undefined;
      }
    }
    if (name === "emit.tsbuildinfo") this.owned!.emit = true;
    return path.join(this.owned!.directory, name);
  }

  /** Whether the directory at the remembered path is still the session's own. */
  private stands(): boolean {
    if (this.owned === undefined) return false;
    const { directory, ownership } = this.owned;
    try {
      const current = fs.lstatSync(directory, { bigint: true });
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
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Lost directory identity ends reuse. An error removing a file from the owned directory propagates.
   * @evidence contracts/common.md#meaningful-documentation The summary states why a file is removed.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Node removes one joined path.
   * @evidence contracts/performance.md#efficient-algorithms One stat and at most one removal, skipped for an emit path nobody has used since the last discard.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The call ends a reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The class states the release.
   */
  public discard(name: WatchBuildInfo.Name): void {
    const owned = this.owned;
    if (owned === undefined || (name === "emit.tsbuildinfo" && !owned.emit))
      return;
    if (!this.stands()) {
      OwnedTempDirectory.forget(owned.directory);
      this.owned = undefined;
      return;
    }
    fs.rmSync(path.join(owned.directory, name), { force: true });
    if (name === "emit.tsbuildinfo") owned.emit = false;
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
    const previous = this.owned;
    const owned = this.stands() ? previous : undefined;
    this.owned = undefined;
    if (previous !== undefined) OwnedTempDirectory.forget(previous.directory);
    if (owned === undefined) return;
    OwnedTempDirectory.release(owned.directory);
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
