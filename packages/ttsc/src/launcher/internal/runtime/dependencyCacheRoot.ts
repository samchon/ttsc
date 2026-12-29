import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../compiler/internal/build/RuntimeEmitBundle";
import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { OwnedTempDirectory } from "../../../internal/OwnedTempDirectory";
import { createProjectTempDirectory } from "../../../internal/createProjectTempDirectory";
import { systemTempOutsideProject } from "../../../internal/systemTempOutsideProject";
import { SourceBuildCacheLayout } from "../../../plugin/internal/source/SourceBuildCacheLayout";
import { RuntimeFilesystem } from "./RuntimeFilesystem";
import { RuntimeManifestRegistry } from "./RuntimeManifestRegistry";

/**
 * The directory dependency builds are cached under.
 *
 * A plugin-descriptor evaluator keeps its builds beside its own result file, so
 * the parent's cleanup of that evaluation removes them too. Otherwise the first
 * manifest's per-run `depCacheDir` is used, shared by every process of one run
 * and removed with it.
 *
 * Without any manifest there is no run to share with: a child whose environment
 * dropped `TTSX_RUNTIME_MANIFEST`, or one that loads its first TypeScript after
 * the launcher removed the manifest. Its builds go to a directory private to
 * this process with removal attempted by one exit callback. A shared directory
 * keyed only by the tsconfig path would let an edited dependency keep running
 * its first build until the temp directory was cleared. The directory is an
 * ordinary private one (`createProjectTempDirectory`), so its place, its owner
 * and its removal after a kill follow the one rule all of them have. Descriptor
 * and run root cleanup is the selecting caller's responsibility.
 *
 * @param env Environment to read the descriptor-evaluation variables from.
 * @param projectRoot Project whose emitted dependencies need private storage.
 * @evidence contracts/common.md#principled-implementation Descriptor, checked-run and manifest-less directories have distinct owners, and a manifest-less one names its process like every other private directory.
 * @evidence contracts/common.md#clear-and-simple-design The selector owns the three execution contexts; placement, ownership and collection stay with the shared allocator.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing manifest selects a genuinely process-owned cache instead of a shared directory keyed by a path.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain descriptor, run and process ownership and cleanup after forced termination, with the injected environment documented following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Environment selection follows native Windows alias rules, and the shared allocator owns the platform's temporary directories.
 * @evidence contracts/performance.md#efficient-algorithms Environment/path selection processes its key/text inputs. Registry access may first read/decode/snapshot inherited manifest bytes or rebuild its M-entry view, then selection scans until a cache is found. Only the first manifest-less request allocates.
 * @evidence contracts/performance.md#reuse-equivalent-work Manifest-less builds reuse the current process-owned directory while it still qualifies for their project. Descriptor and run roots share only their explicit owning evaluation or run.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A new project can disqualify the current private directory. Each accepted directory has its own exit cleanup, and a later process collects what a killed one left.
 */
export function dependencyCacheRoot(
  env: NodeJS.ProcessEnv = process.env,
  projectRoot: string = process.cwd(),
): string {
  // Descriptor evaluators are disposable and must not leave one isolated emit
  // generation in the shared temp cache per load. Their result file already
  // lives in the evaluator-owned directory that the parent removes in
  // `finally`; put dependency emits beside it so that cleanup owns both.
  const descriptorOutput = SidecarEnvironment.read(
    env,
    "TTSC_PLUGIN_DESCRIPTOR_OUT",
  );
  if (
    SidecarEnvironment.read(env, "TTSC_PLUGIN_DESCRIPTOR_LOAD") === "1" &&
    descriptorOutput !== undefined &&
    path.isAbsolute(descriptorOutput)
  ) {
    return path.join(path.dirname(descriptorOutput), "dependency-cache");
  }
  const owner = RuntimeManifestRegistry.runtimeManifests().find(
    (candidate) => candidate.depCacheDir.length !== 0,
  );
  return owner !== undefined
    ? owner.depCacheDir
    : dependencyCacheRoot.privateRoot(projectRoot);
}

/**
 * This process's private dependency cache.
 *
 * @evidence contracts/common.md#principled-implementation A kept directory is qualified again for each project, and a new one comes from the shared allocator.
 * @evidence contracts/common.md#clear-and-simple-design One operation decides between keeping and allocating, and one adds the process's exit cleanup.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a refusal of the kept directory leads to a new one; any other error reaches the caller.
 * @evidence contracts/common.md#meaningful-documentation Each operation states when the directory is kept and who removes it.
 * @evidence contracts/portability.md#os-neutral-implementation Native lstat, lossless realpath and access checks qualify the directory on every platform.
 * @evidence contracts/performance.md#efficient-algorithms Qualification walks ancestry without enumeration.
 * @evidence contracts/performance.md#reuse-equivalent-work A directory that still qualifies serves every later project of the process.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One exit listener per process releases every private root and its renewal claim, and the shared collection covers a kill.
 */
export namespace dependencyCacheRoot {
  /**
   * The directory for a project when no run or evaluation holds one, or when
   * the run's is refused. It is created on first use and removed on exit.
   */
  export function privateRoot(projectRoot: string): string {
    const previous = processRoot;
    const owned = acquire(projectRoot, previous);
    if (owned === previous) return owned;
    if (previous !== undefined && !fs.existsSync(previous)) {
      OwnedTempDirectory.forget(previous);
      ownedRoots.delete(previous);
    }
    ownedRoots.add(owned);
    if (!exitRegistered) {
      exitRegistered = true;
      process.once("exit", () => {
        try {
          // The builds below were served through descriptors this process holds.
          RuntimeEmitBundle.release();
        } catch {
          // Best effort: proceed to release owned directories.
        }
        for (const root of ownedRoots) OwnedTempDirectory.release(root);
        ownedRoots.clear();
      });
    }
    processRoot = owned;
    return owned;
  }

  /**
   * Return `current` while it can still take builds of the project, or allocate
   * a new directory.
   *
   * @param projectRoot The project of the build.
   * @param current The directory acquired before, if any.
   * @param temporaries The system temporary directories to consider, in order;
   *   those of this process and platform by default.
   */
  export function acquire(
    projectRoot: string,
    current: string | undefined,
    temporaries?: Iterable<string>,
  ): string {
    return current !== undefined && serves(current, projectRoot)
      ? current
      : createProjectTempDirectory(
          "ttsx-dep-",
          projectRoot,
          undefined,
          temporaries,
        );
  }
}

let processRoot: string | undefined;
const ownedRoots = new Set<string>();
let exitRegistered = false;

/** Whether the directory is still there, usable and outside the project. */
function serves(directory: string, projectRoot: string): boolean {
  try {
    if (
      !systemTempOutsideProject.allowsChild(directory, [
        projectRoot,
        ...systemTempOutsideProject.invocationRoot(process.cwd()),
      ]) ||
      fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() !==
        true ||
      RuntimeFilesystem.realpathWitness(directory) !== directory
    )
      return false;
    fs.accessSync(directory, fs.constants.W_OK | fs.constants.X_OK);
    return true;
  } catch (error) {
    if (!SourceBuildCacheLayout.refusesDefaultPath(error)) throw error;
    return false;
  }
}
