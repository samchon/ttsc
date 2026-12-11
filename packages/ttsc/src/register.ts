import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "./compiler/internal/build/RuntimeBuildCache";
import { RuntimeEmitBundle } from "./compiler/internal/build/RuntimeEmitBundle";
import { prepareExecution } from "./launcher/internal/prepareExecution";
import { type RuntimeManifest } from "./launcher/internal/runtime/RuntimeManifest";
import { installRuntimeHooks } from "./launcher/internal/runtime/installRuntimeHooks";
import { runtimeRunKey } from "./launcher/internal/runtime/runtimeRunKey";
import { systemRuntimeRunTree } from "./launcher/internal/runtime/systemRuntimeRunTree";
import { withRuntimeDirectoryLock } from "./launcher/internal/runtime/withRuntimeDirectoryLock";
import { writeRuntimeManifest } from "./launcher/internal/runtime/writeRuntimeManifest";

const cleanupDirectories = new Map<
  string,
  {
    canChange?: (directory: string) => boolean;
    runtimeRoot: string;
    buildStore?: string;
    systemProjectRoots?: readonly string[];
  }
>();
let runtimeSequence = 0;

/**
 * Prepare one TypeScript root with the same checked compiler pipeline as ttsx,
 * then expose its transient emit to the already-installed runtime hooks.
 *
 * The process-run key and sequence distinguish prepared roots. Installed hooks
 * own same-root reuse; this adapter only transfers the existing emit manifest.
 * Each prepared directory is retained until host exit, so long sessions can
 * accumulate roots without an earlier eviction boundary.
 *
 * The program runs in this process, so nothing here advances a build's
 * publication while it runs. Each fresh build is instead saved to be parked
 * when the host exits, which lets another run needing the same build go on at
 * once instead of waiting for this host to end.
 */
function prepareEntry(filename: string): RuntimeManifest {
  const execution = prepareExecution(filename, {
    runtimeCacheKey: `register-${runtimeRunKey()}-${++runtimeSequence}`,
    parkRuntimeBuilds: true,
  });
  const manifest: RuntimeManifest = {
    depCacheDir: path.join(execution.cleanupDir, "deps"),
    emitDir: execution.emitDir,
    bundledOutputs: execution.bundledOutputs,
    emittedSources: execution.emittedSources,
    emittedSourceProofFailures: execution.emittedSourceProofFailures,
    entryFile: execution.entryFile,
    entrySource: execution.entrySource,
    tsconfig: execution.tsconfig,
    outputs: execution.outputs,
    moduleOptions: execution.moduleOptions,
    orphanCacheDir: execution.orphanCacheDir,
    projectRoot: execution.projectRoot,
    systemProjectRoots: execution.systemProjectRoots,
    rootDir: execution.rootDir,
  };
  cleanupDirectories.set(execution.cleanupDir, {
    canChange: execution.canChangeRuntimeRun,
    runtimeRoot: execution.runtimeCacheDir,
    buildStore: execution.runtimeBuildCacheDir,
    systemProjectRoots: execution.systemProjectRoots,
  });
  if (execution.canChangeRuntimeRun !== undefined)
    writeRuntimeManifest(
      path.join(execution.cleanupDir, "runtime-manifest.json"),
      manifest,
      execution.canChangeRuntimeRun,
    );
  return manifest;
}

/**
 * Remove every register-owned transient emit when the JavaScript host exits.
 * Cleanup is best-effort and does not override the host's exit status.
 *
 * Each recorded tree is visited once. The builds its preparation saved for
 * parking, fresh or adopted, move into the build store first, under the system
 * cache lock for a system cache. Failed cleanup may leave disk output, and
 * abrupt process termination can bypass this callback.
 */
function cleanupRuntimeOutputs(): void {
  RuntimeEmitBundle.release();
  for (const [
    directory,
    { canChange, runtimeRoot, buildStore, systemProjectRoots },
  ] of cleanupDirectories) {
    try {
      const remove = () => {
        if (systemRuntimeRunTree(directory, canChange) === "protected") return;
        if (buildStore !== undefined)
          RuntimeBuildCache.parkRequested(directory, buildStore, canChange);
        fs.rmSync(directory, { force: true, recursive: true });
      };
      if (canChange !== undefined) {
        if (canChange(directory))
          withRuntimeDirectoryLock(runtimeRoot, remove, systemProjectRoots);
      } else remove();
    } catch {
      // Best effort: cleanup must not replace the host process exit status.
    }
  }
  cleanupDirectories.clear();
}

process.once("exit", cleanupRuntimeOutputs);
installRuntimeHooks({ prepareEntry });
