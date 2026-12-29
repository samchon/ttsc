import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../compiler/internal/build/RuntimeBuildCache";
import { E2ETrace } from "../../../internal/E2ETrace";
import { RuntimeTrash } from "../../../internal/RuntimeTrash";
import { SourceBuildCacheLayout } from "../../../plugin/internal/source/SourceBuildCacheLayout";
import { ProcessOwnedDirectory } from "./ProcessOwnedDirectory";
import { systemRuntimeRunTree } from "./systemRuntimeRunTree";
import { withRuntimeDirectoryLock } from "./withRuntimeDirectoryLock";

/**
 * Relinquish a pinned runtime generation under its runtime-directory lock, and
 * remove it when no other process owns it. Cleanup is best effort during
 * failure handling or launcher teardown; a cleanup error must not hide the
 * original compiler error or replace the child process exit status.
 *
 * A dependency prebuild worker the caller started beside the build owns the run
 * too, so an interrupted run leaves the directory to whoever finds it
 * abandoned: the caller once it stopped its workers, or the next run's sweep.
 * Whoever removes it first parks the builds its processes asked to keep, then
 * retires ordinary trees into `.trash` by a single rename (or deletes
 * `emitted-marker` trees directly when trash retirement is skipped).
 *
 * @param directory The runtime run directory to relinquish and remove.
 * @param runtimeCacheDir The parent runtime cache directory owning the sibling
 *   coordination lock and `.trash`.
 * @param options Optional boundary guard, system project roots, and trace
 *   observer.
 * @evidence contracts/common.md#principled-implementation Relinquishment, ownership inspection, tree classification, requested-build parking and removal execute under the physical runtime-directory lock; live, unknown or protected trees are left intact.
 * @evidence contracts/common.md#clear-and-simple-design One shared helper owns best-effort runtime-directory teardown for both preparation failure handling and launcher teardown, isolating optional trace observation behind one callback parameter.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Ownership and tree safety gates run inside the lock before any mutation; cleanup errors are reported to the optional observer and never replace the caller's original failure or exit status.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs describe cooperative ownership, requested-build parking, trash retirement and best-effort error boundaries.
 * @evidence contracts/portability.md#os-neutral-implementation Cooperative lock, ownership, tree classification, trash retirement and `fs.rmSync` delegate all platform path and process rules to their existing native owners.
 * @evidence contracts/performance.md#efficient-algorithms Acquires the runtime-directory lock once, parks requested builds once, and retires ordinary trees via a single rename instead of synchronous recursive deletion on the exit path.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call performs an effectful directory teardown for one specific run generation.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Acquires and releases the runtime-directory lock within one synchronous boundary; live, unknown, protected or error-blocked trees remain for a later sweep.
 */
export function removeRuntimeRunDirectory(
  directory: string,
  runtimeCacheDir: string,
  options?: {
    canChange?: (directory: string) => boolean;
    systemProjectRoots?: readonly string[];
    observe?: ReturnType<typeof E2ETrace.runtimeCleanup>;
  },
): void {
  const canChange = options?.canChange;
  const observe = options?.observe;
  let stage = "lock";
  try {
    if (canChange?.(directory) === false) return;
    const remove = (sustain: () => void) => {
      observe?.("lock-entered");
      if (canChange?.(directory) === false) return;
      stage = "relinquish";
      ProcessOwnedDirectory.relinquish(directory);
      stage = "ownership";
      const ownership = ProcessOwnedDirectory.ownership(
        directory,
        observe === undefined
          ? undefined
          : (observation) =>
              observe("owner-observation", undefined, undefined, observation),
      );
      observe?.("ownership", ownership);
      if (ownership === "abandoned" || ownership === "unowned") {
        if (canChange?.(directory) === false) return;
        const tree = systemRuntimeRunTree(directory, canChange);
        if (tree === "protected") return;
        stage = "remove";
        // Builds its processes did not store move into the store first, for
        // the next run that needs them.
        RuntimeBuildCache.parkRequested(
          directory,
          path.join(
            runtimeCacheDir,
            SourceBuildCacheLayout.RUNTIME_BUILD_CACHE_DIRNAME,
          ),
          canChange,
        );
        // Retired by one rename, its files are deleted while a later run's
        // program executes, instead of holding this exit (samchon/ttsc#1859).
        if (
          tree === "emitted-marker" ||
          !RuntimeTrash.retire(directory, runtimeCacheDir, canChange)
        ) {
          sustain();
          fs.rmSync(directory, { force: true, recursive: true });
        }
        observe?.("removed", ownership);
      } else {
        observe?.("retained", ownership);
      }
      stage = "lock-release";
    };
    withRuntimeDirectoryLock(
      runtimeCacheDir,
      remove,
      options?.systemProjectRoots,
    );
    observe?.("completed");
  } catch (error) {
    observe?.(stage, undefined, error);
    // Best effort: cleanup must not hide the original failure or exit status.
  }
}
