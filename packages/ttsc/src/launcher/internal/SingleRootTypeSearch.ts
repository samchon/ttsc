import fs from "node:fs";
import path from "node:path";

import { OwnedTempDirectory } from "../../internal/OwnedTempDirectory";
import { createCanonicalTempDirectory } from "../../internal/createCanonicalTempDirectory";
import { systemTempOutsideProject } from "../../internal/systemTempOutsideProject";
import { SourceBuildCacheLayout } from "../../plugin/internal/source/SourceBuildCacheLayout";
import { isPathWithin } from "../../plugin/internal/source/isPathWithin";
import { RuntimeFilesystem } from "./runtime/RuntimeFilesystem";

/**
 * Where a single-root config may lie so the compiler finds the same `@types`
 * and named packages as from the owning config. The compiler searches the
 * `node_modules` of every directory from the config up to the volume root.
 *
 * @evidence contracts/common.md#principled-implementation Each decision compares the dependency directories a compiler would meet from two places.
 * @evidence contracts/common.md#clear-and-simple-design Three operations over one ancestor walk: accept a place, find a private one and mirror the search there.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package name or cache spelling is special; a dependency directory on the path decides.
 * @evidence contracts/common.md#meaningful-documentation States the search the placement preserves.
 * @evidence contracts/portability.md#os-neutral-implementation Native physical paths and directory links reproduce the search on each platform.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Algorithms belong to the operations grouped here.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The grouping holds no result.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The grouping holds no resource.
 */
export namespace SingleRootTypeSearch {
  /**
   * Whether a config in `directory` keeps the search of a config in
   * `configDir`: it lies below it, and no directory in between has
   * dependencies.
   *
   * @evidence contracts/common.md#principled-implementation A place below the owner adds only the directories between them to the search.
   * @evidence contracts/common.md#clear-and-simple-design One containment check and one walk up to the owner.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A dependency directory in between refuses the place, whatever it holds.
   * @evidence contracts/common.md#meaningful-documentation States both conditions of an accepted place.
   * @evidence contracts/portability.md#os-neutral-implementation The owner's native physical path is compared with node:path.
   * @evidence contracts/performance.md#efficient-algorithms One lookup per directory between the two.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The directories may change between builds.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No resource is acquired.
   */
  export function preserves(directory: string, configDir: string): boolean {
    const owner = fs.realpathSync.native(configDir);
    if (!isPathWithin(directory, owner)) return false;
    for (
      let candidate = directory;
      path.relative(owner, candidate) !== "";
      candidate = path.dirname(candidate)
    ) {
      if (dependencyDirectory(candidate) !== undefined) return false;
    }
    return true;
  }

  /**
   * Give a config in the returned directory below `privateRoot` the search of
   * the directories `owners`, volume root first, by linking each one's
   * dependencies at its own depth.
   *
   * @evidence contracts/common.md#principled-implementation One mirrored directory per ancestor keeps the order in which dependencies are found.
   * @evidence contracts/common.md#clear-and-simple-design One loop makes a directory and, where dependencies exist, one link.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every ancestor is mirrored, so an installation between the member and its workspace is kept.
   * @evidence contracts/common.md#meaningful-documentation Names the parameters, the order and the result.
   * @evidence contracts/portability.md#os-neutral-implementation Windows links by junction and other systems by directory link; a byte-named target is linked through its alias.
   * @evidence contracts/performance.md#efficient-algorithms One directory and at most one link per ancestor.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The mirror is private to one build.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns privateRoot and removes the mirror with it.
   */
  export function mirror(
    owners: readonly string[],
    privateRoot: string,
  ): string {
    let directory = privateRoot;
    for (const ancestor of owners) {
      directory = path.join(directory, "p");
      fs.mkdirSync(directory);
      const target = dependencyDirectory(ancestor);
      if (target !== undefined)
        fs.symlinkSync(
          target,
          path.join(directory, "node_modules"),
          process.platform === "win32" ? "junction" : "dir",
        );
    }
    return directory;
  }

  /**
   * Create a private directory whose ancestors add no dependencies to the
   * search of `owners`, in the run's directory or else in a system temp
   * directory. Without `owners` any writable place will do. When every place
   * refuses for permission, the first refusal is thrown.
   *
   * @param make Creates the directory below a parent; `collected` says whether
   *   the parent is the run's own, whose collector takes the directory too.
   * @evidence contracts/common.md#principled-implementation A parent is refused when one of its ancestors has dependencies that the owning config does not search.
   * @evidence contracts/common.md#clear-and-simple-design The run's directory and the temp candidates pass one acceptance and one allocation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refusal for permission tries the next parent, any other failure propagates, and no unsuitable parent is used as a last resort.
   * @evidence contracts/common.md#meaningful-documentation Names the order of the places and the case without owners.
   * @evidence contracts/portability.md#os-neutral-implementation Physical paths identify ancestors, and a run path that is not valid UTF-8 is passed over.
   * @evidence contracts/performance.md#efficient-algorithms One ancestor walk per candidate until the first accepted one.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each build needs its own directory.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned directory belongs to the caller; one in the run's directory is collected with a killed run.
   */
  export function allocate(
    runDirectory: string,
    projectRoot: string,
    configDir: string,
    owners: readonly string[] | undefined,
    make: (prefix: string, directory: string, collected: boolean) => string = (
      prefix,
      directory,
      collected,
    ) =>
      collected
        ? createCanonicalTempDirectory(prefix, directory)
        : OwnedTempDirectory.create(prefix, directory),
  ): string {
    const original = new Set(owners);
    const accepts = (directory: string): boolean =>
      owners === undefined ||
      ancestors(directory).every(
        (ancestor) =>
          original.has(ancestor) || dependencyDirectory(ancestor) === undefined,
      );
    const prefix = ".ttsx-config-";
    const run = RuntimeFilesystem.realpathWitness(runDirectory);
    let refusal: unknown;
    const create = (directory: string): string | undefined => {
      if (!accepts(directory)) return undefined;
      try {
        // Whoever collects a killed run collects what lies inside it too.
        return make(prefix, directory, directory === run);
      } catch (error) {
        if (!SourceBuildCacheLayout.refusesDefaultPath(error)) throw error;
        refusal ??= error;
        return undefined;
      }
    };
    const local = run.includes("\0") ? undefined : create(run);
    if (local !== undefined) return local;
    for (const { directory } of systemTempOutsideProject.candidates(
      projectRoot,
      [configDir, ...systemTempOutsideProject.invocationRoot(process.cwd())],
    )) {
      if (directory === run) continue;
      const fallback = create(directory);
      if (fallback !== undefined) return fallback;
    }
    throw (
      refusal ??
      new Error(
        `ttsx: no private config directory preserves the type search of ${configDir}`,
      )
    );
  }

  /**
   * The directories the compiler searches from `configDir`, volume root first.
   *
   * @evidence contracts/common.md#principled-implementation The search visits the config's directory and every parent.
   * @evidence contracts/common.md#clear-and-simple-design One upward walk, reversed once.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The volume root ends the walk, with no depth limit.
   * @evidence contracts/common.md#meaningful-documentation States the order.
   * @evidence contracts/portability.md#os-neutral-implementation node:path parents end at each platform's volume root.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the path's depth.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure path query.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No resource is acquired.
   */
  export function ancestors(configDir: string): string[] {
    const found: string[] = [];
    for (let directory = configDir; ; ) {
      found.push(directory);
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
    return found.reverse();
  }

  /** Resolve a dependency directory, retaining its alias for a byte path. */
  function dependencyDirectory(ancestor: string): string | undefined {
    const candidate = path.join(ancestor, "node_modules");
    try {
      const target = RuntimeFilesystem.realpathWitness(candidate);
      const bytes = RuntimeFilesystem.rawRealpath(target);
      if (!fs.statSync(bytes ?? target).isDirectory()) return undefined;
      return bytes === undefined ? target : candidate;
    } catch (error) {
      if (!RuntimeFilesystem.isMissingPathError(error)) throw error;
      return undefined;
    }
  }
}
