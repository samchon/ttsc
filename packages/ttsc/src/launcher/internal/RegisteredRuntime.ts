import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../compiler/internal/build/RuntimeBuildCache";
import { RuntimeEmitBundle } from "../../compiler/internal/build/RuntimeEmitBundle";
import { runtimeBuildEnvironment } from "../../compiler/internal/build/runtimeBuildEnvironment";
import { SidecarEnvironment } from "../../compiler/internal/sharedHost/SidecarEnvironment";
import type { ProcessTree } from "../../system/process/ProcessTree";
import { prepareExecution } from "./prepareExecution";
import { RuntimeDependencyPrebuild } from "./runtime/RuntimeDependencyPrebuild";
import { type RuntimeManifest } from "./runtime/RuntimeManifest";
import { runtimeRunKey } from "./runtime/runtimeRunKey";
import { systemRuntimeRunTree } from "./runtime/systemRuntimeRunTree";
import { withRuntimeDirectoryLock } from "./runtime/withRuntimeDirectoryLock";
import { writeRuntimeManifest } from "./runtime/writeRuntimeManifest";

/**
 * The checked builds a program loads under `ttsc/register`, from the first root
 * it reaches until it ends.
 *
 * The program runs in this process, so nothing here advances a build's
 * publication while it runs. Each fresh build is instead saved to be parked
 * when its last reader finishes. Excluded entries release the unused project
 * immediately. This lets another run needing the same build go on at once
 * instead of waiting for this host to end.
 *
 * WARNING (samchon/ttsc#2198): nothing here listens for a signal. The program
 * shares this process, and any listener removes the default action that ends
 * it, so a listener kept every interrupted program alive. A program that dies
 * by a signal skips {@link finish}, and the next run sweeps what it left. One
 * that handles the signal itself reports it through its exit status.
 *
 * @evidence contracts/common.md#principled-implementation Every root goes through prepareExecution, the pipeline ttsx itself uses, and only its accepted emit is handed to the hooks.
 * @evidence contracts/common.md#clear-and-simple-design One object owns the prepared directories and the shared workers; `ttsc/register` only connects it to the module hooks and the exit event.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed preparation reaches the program as its own error, and cleanup never replaces the exit status.
 * @evidence contracts/common.md#meaningful-documentation States who publishes, why no signal is held and what an interrupted program leaves.
 * @evidence contracts/portability.md#os-neutral-implementation Paths are native and workers are started and stopped through ProcessTree.
 * @evidence contracts/performance.md#efficient-algorithms Each root is prepared once by its caller, and cleanup visits each prepared directory once.
 * @evidence contracts/performance.md#reuse-equivalent-work Roots of one project, store and build environment share one set of workers, and stored builds are adopted by the next root.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Prepared directories live until `finish`, so a long session can accumulate roots without an earlier eviction boundary.
 */
export class RegisteredRuntime {
  private readonly directories = new Map<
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

  /**
   * Workers by selection. The first run of a selection owns them and collects
   * all served-project notes before cleanup removes any of the later runs in
   * insertion order.
   */
  private readonly prebuilds = new Map<
    string,
    { directories: string[]; prebuild: RuntimeDependencyPrebuild.Deferred }
  >();

  private sequence = 0;

  /** @param system The operating system the prebuild workers are asked of. */
  public constructor(private readonly system?: ProcessTree.System) {}

  /**
   * Prepare one TypeScript root with the same checked compiler pipeline as
   * ttsx, then expose its transient emit to the already-installed hooks.
   *
   * The process-run key and sequence distinguish prepared roots. Installed
   * hooks own same-root reuse. Parallel dependency prebuild workers start
   * beside the first compile, an entry's or a dependency's, seeded from prior
   * runs or referenced workspace packages exporting TypeScript under the active
   * Node conditions. They are unref'd so short-lived processes exit
   * immediately.
   *
   * @param filename The root the program is about to load.
   * @returns What the hooks need to serve the root's checked emit.
   * @evidence contracts/common.md#principled-implementation The manifest names only outputs `prepareExecution` accepted, and an error of that pipeline is thrown to the program unchanged.
   * @evidence contracts/common.md#clear-and-simple-design The pipeline compiles; this method shares the workers and records what `finish` has to clean.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Workers of a preparation that failed are stopped instead of being left to finish.
   * @evidence contracts/common.md#meaningful-documentation The prose states what distinguishes a root, who reuses it and why the workers hold nothing up.
   * @evidence contracts/portability.md#os-neutral-implementation Paths are joined natively, and workers start through `ProcessTree`.
   * @evidence contracts/performance.md#efficient-algorithms One preparation per call and one lookup of its selection.
   * @evidence contracts/performance.md#reuse-equivalent-work Roots of one store, project and build environment share the workers the first of them started.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only accepted roots enter the two maps for finish. A failed manifest releases its emit and stops workers started for that root alone.
   */
  public prepareEntry(filename: string): RuntimeManifest {
    let prebuild: RuntimeDependencyPrebuild.Deferred | undefined;
    let owned = false;
    let rememberDependencies: ((completed: boolean) => void) | undefined;
    let selection: string | undefined;
    let execution: ReturnType<typeof prepareExecution>;
    const stopOwned = (): void => {
      if (!owned) return;
      try {
        prebuild?.sync();
      } catch {
        // A refused signal cannot replace the original error or prevent
        // cleanup. The worker's own claim still protects its run (#3309).
      }
    };
    try {
      execution = prepareExecution(filename, {
        runtimeCacheKey: `register-${runtimeRunKey()}-${++this.sequence}`,
        parkRuntimeBuilds: true,
        onCompile: () => prebuild?.compile(),
        onRuntimeDirectory: (run) => {
          const store = run.runtimeBuildCacheDir;
          if (store === undefined || run.canChangeRuntimeRun?.(store) === false)
            return;
          selection = JSON.stringify([
            store,
            run.tsconfig,
            run.projectRoot,
            run.systemProjectRoots,
            runtimeBuildEnvironment(process.env),
          ]);
          prebuild = this.prebuilds.get(selection)?.prebuild;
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
            system: this.system,
            environment: (manifest) => prebuildEnvironment(run, manifest),
          });
          rememberDependencies = (completed) => {
            if (run.canChangeRuntimeRun?.(store) === false) return;
            RuntimeDependencyPrebuild.remember({
              runDirs: this.prebuilds.get(selection!)?.directories ?? [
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
      stopOwned();
      throw error;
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
    // A failed write leaves no reader. Commit the selection and cleanup
    // records only once the run can be handed to the hooks (#3309).
    if (execution.canChangeRuntimeRun !== undefined) {
      try {
        writeRuntimeManifest(
          path.join(execution.cleanupDir, "runtime-manifest.json"),
          manifest,
          execution.canChangeRuntimeRun,
        );
      } catch (error) {
        stopOwned();
        prepareExecution.abandon(execution);
        throw error;
      }
    }
    if (selection !== undefined && prebuild !== undefined) {
      if (owned)
        this.prebuilds.set(selection, {
          directories: [execution.cleanupDir],
          prebuild,
        });
      else
        this.prebuilds.get(selection)?.directories.push(execution.cleanupDir);
    }
    this.directories.set(execution.cleanupDir, {
      canChange: execution.canChangeRuntimeRun,
      runtimeRoot: execution.runtimeCacheDir,
      buildStore: execution.runtimeBuildCacheDir,
      systemProjectRoots: execution.systemProjectRoots,
      prebuild: owned ? prebuild : undefined,
      rememberDependencies,
    });
    return manifest;
  }

  /**
   * Start the workers of every prepared selection whose list names a dependency
   * this process is about to compile. The program shares this process, so no
   * launcher can be asked to start them, and starting them does not wait.
   *
   * @param tsconfig The config of the dependency about to be compiled.
   * @evidence contracts/common.md#principled-implementation Each selection's own list decides whether its workers start.
   * @evidence contracts/common.md#clear-and-simple-design The dependency is offered to every selection, and `RuntimeDependencyPrebuild` answers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The dependency itself is still compiled by its caller; a worker never stands for a finished build.
   * @evidence contracts/common.md#meaningful-documentation The prose states why this process starts them and that it does not wait.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation `RuntimeDependencyPrebuild` compares the configs and starts the workers.
   * @evidence contracts/performance.md#efficient-algorithms One question per prepared selection.
   * @evidence contracts/performance.md#reuse-equivalent-work Workers that started already are not started again.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources `finish` stops the workers this can start.
   */
  public compileDependency(tsconfig: string): void {
    for (const { prebuild } of this.prebuilds.values())
      prebuild.compile(tsconfig);
  }

  /**
   * Remove every transient emit when the JavaScript host exits. Cleanup is
   * best-effort and does not override the host's exit status.
   *
   * Each recorded tree is visited once. Any still-running dependency prebuild
   * workers are signalled synchronously, the run's served dependency projects
   * are saved for future starts, and the builds its preparation saved for
   * parking, fresh or adopted, move into the build store first, under the
   * system cache lock for a system cache. Failed cleanup may leave disk
   * output.
   *
   * @param code The status the host ends with.
   * @evidence contracts/common.md#principled-implementation Workers stop before their directory is removed, and a system run is removed only under its lock and while its ownership holds.
   * @evidence contracts/common.md#clear-and-simple-design One loop stops, remembers, parks and removes each recorded run.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed removal is left for the next run's sweep and never changes the program's status.
   * @evidence contracts/common.md#meaningful-documentation The prose states the order and what a failure leaves.
   * @evidence contracts/portability.md#os-neutral-implementation Workers are signalled through `ProcessTree`, whose rule each platform has.
   * @evidence contracts/performance.md#efficient-algorithms Each recorded run is visited once.
   * @evidence contracts/performance.md#reuse-equivalent-work Fresh and adopted builds move into the store, where a later run adopts them.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Workers, bundles, directories and both records are released.
   */
  public finish(code: number): void {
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
    ] of this.directories) {
      try {
        prebuild?.sync();
        rememberDependencies?.(completed);
        const remove = (sustain?: () => void) => {
          if (systemRuntimeRunTree(directory, canChange) === "protected")
            return;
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
    this.directories.clear();
    this.prebuilds.clear();
  }
}

/**
 * Environment handed to a `ttsc/register` dependency prebuild worker: exact
 * host `process.env` plus only the unkeyed `TTSX_RUNTIME_*` run channels, so
 * every worker's `runtimeBuildEnvironment` cache key matches the host process.
 */
function prebuildEnvironment(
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
