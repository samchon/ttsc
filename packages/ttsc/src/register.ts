import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "./compiler/internal/build/RuntimeBuildCache";
import { RuntimeEmitBundle } from "./compiler/internal/build/RuntimeEmitBundle";
import { runtimeBuildEnvironment } from "./compiler/internal/build/runtimeBuildEnvironment";
import { SidecarEnvironment } from "./compiler/internal/sharedHost/SidecarEnvironment";
import { prepareExecution } from "./launcher/internal/prepareExecution";
import { RuntimeDependencyPrebuild } from "./launcher/internal/runtime/RuntimeDependencyPrebuild";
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
    prebuild?: RuntimeDependencyPrebuild.Deferred;
    rememberDependencies?: (completed: boolean) => void;
  }
>();
// The first run of a selection owns its workers and collects all served-project
// notes before cleanup removes any of the later runs in insertion order.
const prebuildRuns = new Map<
  string,
  { directories: string[]; prebuild: RuntimeDependencyPrebuild.Deferred }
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
 * when its last reader finishes. Excluded entries release the unused project
 * immediately. This lets another run needing the same build go on at once
 * instead of waiting for this host to end. Parallel dependency prebuild workers
 * start beside the first compile, an entry's or a dependency's, seeded from
 * prior runs or referenced workspace packages exporting TypeScript under the
 * active Node conditions. They are unref'd so short-lived processes exit
 * immediately.
 */
function prepareEntry(filename: string): RuntimeManifest {
  let prebuild: RuntimeDependencyPrebuild.Deferred | undefined;
  let owned = false;
  let rememberDependencies: ((completed: boolean) => void) | undefined;
  let selection: string | undefined;
  let execution: ReturnType<typeof prepareExecution>;
  try {
    execution = prepareExecution(filename, {
      runtimeCacheKey: `register-${runtimeRunKey()}-${++runtimeSequence}`,
      parkRuntimeBuilds: true,
      onCompile: () => prebuild?.compile(),
      onRuntimeDirectory: (run) => {
        const store = run.runtimeBuildCacheDir;
        if (
          store === undefined ||
          process.env.TTSX_DISABLE_CACHE === "1" ||
          process.env.TTSC_PLUGIN_DESCRIPTOR_LOAD === "1" ||
          run.canChangeRuntimeRun?.(store) === false
        )
          return;
        selection = JSON.stringify([
          store,
          run.tsconfig,
          run.projectRoot,
          run.systemProjectRoots,
          runtimeBuildEnvironment(process.env),
        ]);
        prebuild = prebuildRuns.get(selection)?.prebuild;
        if (prebuild !== undefined) return;
        owned = true;
        prebuild = RuntimeDependencyPrebuild.defer({
          runDir: run.processDir,
          store,
          orphanCacheDir: run.orphanCacheDir,
          entry: run.entry,
          tsconfig: run.tsconfig,
          projectRoot: run.projectRoot,
          systemProjectRoots: run.systemProjectRoots,
          canChange: run.canChangeRuntimeRun,
          plugins: undefined,
          unref: true,
          environment: (manifest) => registerPrebuildEnvironment(run, manifest),
        });
        rememberDependencies = (completed) => {
          if (run.canChangeRuntimeRun?.(store) === false) return;
          RuntimeDependencyPrebuild.remember({
            runDirs: prebuildRuns.get(selection!)?.directories ?? [
              run.processDir,
            ],
            completed,
            store,
            entry: run.entry,
            tsconfig: run.tsconfig,
            plugins: undefined,
            canChange: run.canChangeRuntimeRun,
          });
        };
      },
    });
  } catch (error) {
    if (owned) prebuild?.sync();
    throw error;
  }
  if (selection !== undefined && prebuild !== undefined) {
    if (owned)
      prebuildRuns.set(selection, {
        directories: [execution.cleanupDir],
        prebuild,
      });
    else prebuildRuns.get(selection)?.directories.push(execution.cleanupDir);
  }
  const manifest: RuntimeManifest = {
    depCacheDir: path.join(execution.cleanupDir, "deps"),
    runDir: execution.cleanupDir,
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
    prebuild: owned ? prebuild : undefined,
    rememberDependencies,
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
 * Start the workers of every prepared selection whose list names a dependency
 * this process is about to compile. The program shares this process, so no
 * launcher can be asked to start them, and starting them does not wait.
 */
function prebuildDependents(tsconfig: string): void {
  for (const { prebuild } of prebuildRuns.values()) prebuild.compile(tsconfig);
}

/**
 * Environment handed to a `ttsc/register` dependency prebuild worker: exact
 * host `process.env` plus only the unkeyed `TTSX_RUNTIME_*` run channels, so
 * every worker's `runtimeBuildEnvironment` cache key matches the host process.
 */
function registerPrebuildEnvironment(
  run: {
    processDir: string;
    cacheDir: string;
    systemProjectRoots?: readonly string[];
  },
  manifest: string,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    TTSX_RUNTIME_MANIFEST: manifest,
    TTSX_RUNTIME_CACHE_DIR: run.cacheDir,
    TTSX_RUNTIME_RUN_DIR: run.processDir,
    TTSX_RUNTIME_RUNS_DIR: path.dirname(run.processDir),
  };
  SidecarEnvironment.write(
    environment,
    "TTSX_RUNTIME_SYSTEM_PROJECTS",
    run.systemProjectRoots === undefined
      ? undefined
      : JSON.stringify(run.systemProjectRoots),
  );
  return environment;
}

/**
 * Remove every register-owned transient emit when the JavaScript host exits.
 * Cleanup is best-effort and does not override the host's exit status.
 *
 * Each recorded tree is visited once. Any still-running dependency prebuild
 * workers are signalled synchronously, the run's served dependency projects are
 * saved for future starts, and the builds its preparation saved for parking,
 * fresh or adopted, move into the build store first, under the system cache
 * lock for a system cache. Failed cleanup may leave disk output.
 *
 * WARNING (samchon/ttsc#2198): this module listens for no signal. The program
 * shares this process, and any listener removes the default action that ends
 * it, so a listener kept every interrupted program alive. A program that dies
 * by a signal skips this callback, and the next run sweeps what it left. One
 * that handles the signal itself reports it through its exit status.
 *
 * @param code The status the host ends with.
 */
function cleanupRuntimeOutputs(code: number): void {
  const completed = RuntimeDependencyPrebuild.completed(code);
  RuntimeEmitBundle.release();
  for (const [
    directory,
    {
      canChange,
      runtimeRoot,
      buildStore,
      systemProjectRoots,
      prebuild,
      rememberDependencies,
    },
  ] of cleanupDirectories) {
    try {
      prebuild?.sync();
      rememberDependencies?.(completed);
      const remove = (sustain?: () => void) => {
        if (systemRuntimeRunTree(directory, canChange) === "protected") return;
        if (buildStore !== undefined)
          RuntimeBuildCache.parkRequested(directory, buildStore, canChange);
        sustain?.();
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
  prebuildRuns.clear();
}

process.once("exit", cleanupRuntimeOutputs);
installRuntimeHooks({
  prepareEntry,
  onDependencyCompile: prebuildDependents,
});
