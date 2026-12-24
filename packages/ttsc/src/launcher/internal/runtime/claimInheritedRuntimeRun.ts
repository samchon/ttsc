import fs from "node:fs";
import path from "node:path";

import { SourceBuildCacheLayout } from "../../../plugin/internal/source/SourceBuildCacheLayout";
import { ProcessOwnedDirectory } from "./ProcessOwnedDirectory";
import { systemRuntimeRunCanChange } from "./systemRuntimeRunCanChange";
import { withRuntimeDirectoryLock } from "./withRuntimeDirectoryLock";

/**
 * Claim the ttsx run a process inherited, before another preload or the program
 * can use its output.
 *
 * The launcher can be killed after it starts a child, so the child must publish
 * its own owner record. While the launcher or the parent process still owns the
 * run, the record alone suffices (`ProcessOwnedDirectory.join`), and a program
 * that starts many processes takes no lock for them (samchon/ttsc#2207).
 * Otherwise the child publishes it under the lock that default clean uses, so
 * either clean sees its live claim or the child fails before user code if clean
 * removed the run first. NODE_OPTIONS passes the preload to descendants as
 * well. A child without the inherited runtime manifest uses its own cache and
 * claims no part of the parent's run.
 *
 * @param env The environment the process started with.
 * @param parent The process that started it.
 * @param lock Runs a claim under the runtime directory lock.
 * @throws When the inherited run is not one this process may own.
 * @evidence contracts/common.md#principled-implementation The run's channels are cross-checked against each other and the physical entries before anything is written, and the claim is the record that clean reads.
 * @evidence contracts/common.md#clear-and-simple-design One function decides and claims; the preload only calls it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An invalid channel or an unsafe entry throws before user code instead of running without a claim.
 * @evidence contracts/common.md#meaningful-documentation States why a child claims, when it takes the lock and what it does without a manifest.
 * @evidence contracts/portability.md#os-neutral-implementation Paths are compared in their native spelling and entries are read by `lstat`.
 * @evidence contracts/performance.md#efficient-algorithms A child beside a running owner publishes one record and takes no lock.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each process publishes its own claim.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One record per process, which ends with it; the lock is released before the program starts.
 */
export function claimInheritedRuntimeRun(
  env: NodeJS.ProcessEnv,
  parent: number,
  lock: typeof withRuntimeDirectoryLock = withRuntimeDirectoryLock,
): void {
  const directory = env.TTSX_RUNTIME_RUN_DIR;
  const manifest = env.TTSX_RUNTIME_MANIFEST;
  const runtime = env.TTSX_RUNTIME_CACHE_DIR;
  const runs = env.TTSX_RUNTIME_RUNS_DIR;
  if (
    directory === undefined ||
    manifest === undefined ||
    manifest.length === 0
  )
    return;
  if (
    !path.isAbsolute(directory) ||
    runtime === undefined ||
    !path.isAbsolute(runtime) ||
    runs === undefined ||
    !path.isAbsolute(runs) ||
    path.dirname(directory) !== runs
  ) {
    throw new Error(`ttsx: invalid runtime run directory: ${directory}`);
  }
  const encodedRoots = env.TTSX_RUNTIME_SYSTEM_PROJECTS;
  let systemProjectRoots: readonly string[] | undefined;
  let canChange: ((candidate: string) => boolean) | undefined;
  if (encodedRoots !== undefined) {
    const roots: unknown = JSON.parse(encodedRoots);
    if (
      !Array.isArray(roots) ||
      roots.length === 0 ||
      !roots.every(
        (root: unknown) => typeof root === "string" && path.isAbsolute(root),
      ) ||
      runs !==
        path.join(runtime, SourceBuildCacheLayout.RUNTIME_PROJECT_DIRNAME) ||
      (manifest !== path.join(directory, "runtime-manifest.json") &&
        manifest !== path.join(directory, "prebuild-manifest.json"))
    )
      throw new Error(
        `ttsx: invalid system runtime run directory: ${directory}`,
      );
    const projectRoots = roots;
    systemProjectRoots = projectRoots;
    canChange = (candidate) =>
      systemRuntimeRunCanChange(candidate, runtime, projectRoots);
    if (!canChange(directory))
      throw new Error(`ttsx: unsafe runtime run directory: ${directory}`);
  }
  const qualify = () => {
    if (canChange !== undefined) {
      if (!canChange(directory))
        throw new Error(`ttsx: unsafe runtime run directory: ${directory}`);
      const manifestEntry = fs.lstatSync(manifest);
      if (!manifestEntry.isFile() || manifestEntry.nlink !== 1)
        throw new Error(`ttsx: unsafe system runtime manifest: ${manifest}`);
    }
    const entry = fs.lstatSync(directory);
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw new Error(`ttsx: unsafe runtime run directory: ${directory}`);
    }
  };
  qualify();
  // A run key starts with the pid of the process that claimed it.
  const claimant = Number.parseInt(path.basename(directory), 10);
  if (
    !ProcessOwnedDirectory.join(
      directory,
      Number.isNaN(claimant) ? [parent] : [claimant, parent],
      canChange,
    )
  )
    lock(
      runtime,
      () => {
        qualify();
        ProcessOwnedDirectory.admit(directory, process.pid, canChange);
      },
      systemProjectRoots,
    );
}
