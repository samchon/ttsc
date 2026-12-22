import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { E2ETrace } from "../../../internal/E2ETrace";
import { ProcessTree } from "./ProcessTree";
import { workspaceReferenceDependencies } from "./workspaceReferenceDependencies";
import { writeRuntimeManifest } from "./writeRuntimeManifest";

/**
 * Build the dependency projects a program used last time while its entry
 * project builds, instead of one after another at their first import.
 *
 * A program that imports workspace packages exporting TypeScript reaches each
 * package's own project only once it runs, so a run that rebuilt them compiled
 * them serially, each blocking the module that imported it, and none before the
 * entry project finished (samchon/ttsc#1859). Which projects a program reaches
 * is known after its first run: every process of the run notes each dependency
 * project it served in the run directory, and the launcher keeps that list in
 * the runtime build store, keyed by the entry project and its plugin policy.
 * The next run starts parallel worker processes (four on up to four-core hosts,
 * scaling up to eight on wider hosts) for the listed projects as soon as its
 * run directory exists; when no prior list exists yet, the first run seeds from
 * transitive workspace `references` whose packages expose TypeScript under the
 * active Node export conditions (samchon/ttsc#2122). Each worker builds or
 * adopts its projects through the same per-run dependency cache, lock and store
 * as the program, which then finds each ready or waits for the worker holding
 * its lock. Starting them only after the entry build was measured to double the
 * cost of a run whose edit reached both the entry and a dependency. A worker's
 * cache decisions are speculative, so it reports them apart from the program's
 * own (`RuntimeBuildExplanation.speculative`), and a run whose entry build
 * fails stops its workers.
 *
 * No worker starts when `NODE_OPTIONS` selects an inspector, since a worker
 * runs under the program's options and would open, or wait for, a debugger of
 * its own.
 *
 * The list is a hint, not an input: a project the program no longer reaches
 * costs a build it did not need, and one it newly reaches is built at its first
 * import as before and listed for the next run. Workers still running when the
 * program ends are stopped together with the compiler each runs
 * (`ProcessTree`), since their only remaining value is a build a later run can
 * make itself; the run directory they write into goes next.
 *
 * @evidence contracts/common.md#principled-implementation Workers run the program's own dependency build under the program's environment and the run's manifest, so the per-run cache key, lock and store entry are the ones the program asks for.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns the list file, its record in the store and the worker lifecycle; the build itself stays with the runtime hooks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed or stopped worker changes nothing the program relies on: the program builds what it needs itself.
 * @evidence contracts/common.md#meaningful-documentation Native prose states where the list comes from, how workers meet the program and why stale entries are harmless.
 * @evidence contracts/portability.md#os-neutral-implementation Workers are the current Node executable with argument arrays and no shell, started and stopped as process trees through ProcessTree; paths are native.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups operations; each states its cost.
 * @evidence contracts/performance.md#reuse-equivalent-work A worker's build is the program's own build of that project in this run, shared through the run's dependency cache.
 * @evidence contracts/performance.md#bound-retention-and-release-resources At most eight workers run (four on hosts with up to four cores); the launcher stops and joins them before the run directory goes, and in-process `ttsc/register` hosts unref and synchronously stop them on exit.
 */
export namespace RuntimeDependencyPrebuild {
  /** File in a run directory listing the dependency projects it served. */
  export const USED_FILENAME = "dependency-projects.txt";

  /**
   * Note that this run served `tsconfig`'s project. Called by every process of
   * a run once per project.
   *
   * @param runDir The run directory.
   * @param tsconfig The served project's config.
   * @param canChange Current directory qualification for a system run.
   * @evidence contracts/common.md#principled-implementation One appended line per noted project; duplicates from several processes are removed when the list is kept.
   * @evidence contracts/common.md#clear-and-simple-design One append.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed append only loses a hint.
   * @evidence contracts/common.md#meaningful-documentation The prose states who calls it.
   * @evidence contracts/portability.md#os-neutral-implementation Native append of a native path and a line feed.
   * @evidence contracts/performance.md#efficient-algorithms One small append.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Noting is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The file lives in the run directory and goes with it.
   */
  export function note(
    runDir: string,
    tsconfig: string,
    canChange?: (directory: string) => boolean,
  ): void {
    try {
      const file = path.join(runDir, USED_FILENAME);
      if (canChange === undefined) fs.appendFileSync(file, tsconfig + "\n");
      else if (canChange(runDir)) {
        const descriptor = openHint(file, true);
        try {
          fs.appendFileSync(descriptor, tsconfig + "\n");
        } finally {
          fs.closeSync(descriptor);
        }
      }
    } catch {
      /* The next run builds this project at its first import. */
    }
  }

  /**
   * Whether a program ended by itself, so a run that served no dependency
   * states that its entry needs none ({@link remember}).
   *
   * A signal ends a process with that signal, or with 128 plus its number when
   * the program handles it and reports it the way a shell does.
   *
   * @param code The program's exit status, or null without one.
   * @param signal The signal that ended the program, if any.
   * @evidence contracts/common.md#principled-implementation The two forms are the ones Node and POSIX shells report for a program a signal ended.
   * @evidence contracts/common.md#clear-and-simple-design The launcher and the in-process host share one rule.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown status is not taken as completion.
   * @evidence contracts/common.md#meaningful-documentation The prose states the convention and what the answer is for.
   * @evidence contracts/portability.md#os-neutral-implementation Windows reports a handled signal through the same status and a killed process without a completion status.
   * @evidence contracts/performance.md#efficient-algorithms Two comparisons.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure predicate shares nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function completed(
    code: number | null,
    signal: NodeJS.Signals | null = null,
  ): boolean {
    return signal === null && code !== null && code <= 128;
  }

  /**
   * Keep the projects this run served for the next run of the same entry.
   * Called by the launcher before the run directory goes.
   *
   * A completed program that served none is recorded as an empty list, which
   * tells the next run to prebuild nothing. Without that record, "served no
   * dependency" and "never ran" are the same stored form, so every later run
   * prebuilds every reference (samchon/ttsc#2158). A program that was
   * interrupted ({@link completed}), or that failed before it started, leaves
   * the previous record.
   *
   * @param props.runDirs The run directories whose processes noted projects.
   * @param props.completed Whether the program ended by itself. An interrupted
   *   one may not have reached its dependencies, so its empty list is dropped.
   * @param props.store The runtime build store.
   * @param props.tsconfig The entry project's config.
   * @param props.plugins The run's plugin policy.
   * @param props.canChange Current directory qualification for system storage.
   * @evidence contracts/common.md#principled-implementation The record holds the sorted distinct projects of this run, replacing the previous run's; an empty one states that a completed program served none.
   * @evidence contracts/common.md#clear-and-simple-design One read per run directory and one atomic write.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An interrupted run that served no dependency leaves the record as it was, and an unreadable note writes nothing instead of an empty list.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to call it.
   * @evidence contracts/portability.md#os-neutral-implementation Native read, write and rename within the store.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the noted lines.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The record is a hint for later runs.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One record per entry and policy, collected with the store's other files.
   */
  export function remember(props: {
    runDirs: readonly string[];
    completed: boolean;
    store: string;
    tsconfig: string;
    plugins: false | undefined;
    canChange?: (directory: string) => boolean;
  }): void {
    try {
      const served = new Set<string>();
      for (const runDir of props.runDirs) {
        if (props.canChange?.(runDir) === false) return;
        for (const line of readNotes(runDir, props.canChange !== undefined))
          if (path.isAbsolute(line)) served.add(line);
      }
      const projects = [...served].sort();
      if (
        (projects.length === 0 && !props.completed) ||
        props.canChange?.(props.store) === false
      )
        return;
      const record = recordFile(props.store, props.tsconfig, props.plugins);
      const temporary = `${record}.${process.pid}.${crypto.randomUUID()}.tmp`;
      fs.mkdirSync(props.store, { recursive: true });
      fs.writeFileSync(temporary, JSON.stringify(projects), { flag: "wx" });
      fs.renameSync(temporary, record);
    } catch {
      /* Without a record the next run builds dependencies as they load. */
    }
  }

  /** The lines noted in one run directory, or none when nothing was served. */
  function readNotes(runDir: string, guarded: boolean): string[] {
    const hint = path.join(runDir, USED_FILENAME);
    if (fs.lstatSync(hint, { throwIfNoEntry: false }) === undefined) return [];
    let text: string;
    if (!guarded) text = fs.readFileSync(hint, "utf8");
    else {
      const descriptor = openHint(hint, false);
      try {
        text = fs.readFileSync(descriptor, "utf8");
      } finally {
        fs.closeSync(descriptor);
      }
    }
    return text.split(/\r?\n/);
  }

  /** Open an ordinary, singly linked hint with append semantics for writers. */
  function openHint(file: string, append: boolean): number {
    const entry = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
    if (entry !== undefined && (!entry.isFile() || entry.nlink !== 1n))
      throw new Error(`ttsx: unsafe dependency hint: ${file}`);
    const flags =
      (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
    const mode =
      flags |
      (append
        ? fs.constants.O_APPEND | fs.constants.O_WRONLY
        : fs.constants.O_RDONLY);
    let descriptor: number;
    if (append && entry === undefined) {
      try {
        descriptor = fs.openSync(
          file,
          mode | fs.constants.O_CREAT | fs.constants.O_EXCL,
          0o600,
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const created = fs.lstatSync(file, { bigint: true });
        if (!created.isFile() || created.nlink !== 1n) throw error;
        descriptor = fs.openSync(file, mode);
      }
    } else descriptor = fs.openSync(file, mode);
    try {
      const opened = fs.fstatSync(descriptor, { bigint: true });
      const current = fs.lstatSync(file, { bigint: true });
      if (
        !opened.isFile() ||
        opened.nlink !== 1n ||
        !current.isFile() ||
        current.nlink !== 1n ||
        current.dev !== opened.dev ||
        current.ino !== opened.ino
      )
        throw new Error(`ttsx: unsafe dependency hint: ${file}`);
      return descriptor;
    } catch (error) {
      fs.closeSync(descriptor);
      throw error;
    }
  }

  /**
   * Stop handle returned by {@link start}, combining async worker shutdown with
   * a synchronous signalling entry for host exit callbacks.
   *
   * @evidence contracts/common.md#principled-implementation Async callers join worker close while synchronous exit callbacks signal the same worker set without awaiting.
   * @evidence contracts/common.md#clear-and-simple-design One callable interface preserves compatibility with async callers while exposing synchronous exit signalling.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Both shutdown paths target only the workers owned by this start invocation.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes async join from synchronous exit signalling.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface declaration carries no native operation; ProcessTree owns platform signalling.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface declaration chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface declaration coordinates no shared work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface declaration owns no resource; start owns worker handles.
   */
  export interface StopHandle {
    (): Promise<void>;
    /**
     * Synchronously signal every still-running worker without awaiting close.
     *
     * @evidence contracts/common.md#principled-implementation Delegates each worker handle to ProcessTree.killSync so exit hooks do not leave background compilers running.
     * @evidence contracts/common.md#clear-and-simple-design One method gives synchronous exit hooks direct access to the worker list.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Signals only workers launched by this handle.
     * @evidence contracts/common.md#meaningful-documentation States synchronous non-awaiting behavior.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation Method signature carries no native operation; ProcessTree.killSync owns platform signalling.
     * @evidenceExclude contracts/performance.md#efficient-algorithms Method signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Signalling is a shutdown effect.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Method signature retains no handle.
     */
    sync(): void;
  }

  /**
   * Start building the projects the last run of this entry served — or, when no
   * valid list is recorded, the transitive workspace `references` exposing
   * TypeScript under the active Node conditions — or return a no-op when none
   * apply. A recorded empty list is the answer that the entry serves none, so
   * it starts nothing (samchon/ttsc#2158). Called before the entry project
   * builds.
   *
   * @param props.runDir The run directory, which holds the run's dependency
   *   cache.
   * @param props.store The runtime build store.
   * @param props.orphanCacheDir The run's orphan store, whose parent names the
   *   run's cache root to the workers, so they build into and look up in the
   *   program's store.
   * @param props.tsconfig The entry project's config.
   * @param props.projectRoot The entry project's root.
   * @param props.systemProjectRoots Consumer boundaries of a system cache.
   * @param props.canChange Current directory qualification for system storage.
   * @param props.plugins The run's plugin policy.
   * @param props.execArgv Node `execArgv` used to read active `--conditions`
   *   for first-run reference seeding (defaults to `process.execArgv`).
   * @param props.unref When true, unref spawned workers so in-process hosts
   *   like `ttsc/register` do not hang awaiting background workers at exit.
   * @param props.environment The environment the program will run under, for
   *   the worker manifest named.
   * @returns A function that stops every worker still running and resolves once
   *   each has exited, plus a synchronous `.sync()` helper for exit hooks.
   * @evidence contracts/common.md#principled-implementation Workers get the program's environment, so their cache keys are the program's; their manifest carries the run's dependency cache, cache root and plugin policy and owns no source, so a worker's builds land in the store the program looks up. First-run reference seeding admits only packages exposing TypeScript under the active Node conditions.
   * @evidence contracts/common.md#clear-and-simple-design Projects are dealt round-robin to bounded parallel workers (4 to 8 by CPU parallelism).
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing config drops out of the list; a worker failure is not reported, because the program builds what it needs itself.
   * @evidence contracts/common.md#meaningful-documentation Parameters state their roles and the result's contract.
   * @evidence contracts/portability.md#os-neutral-implementation The current Node executable, an argument array and hidden windows; stopping ends each worker with the compiler it runs.
   * @evidence contracts/performance.md#efficient-algorithms One record read, or a reference scan when that record is missing or torn, and bounded worker starts.
   * @evidence contracts/performance.md#reuse-equivalent-work See the namespace.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Child handles are held until the returned function joins or synchronously signals them.
   */
  export function start(props: {
    runDir: string;
    store: string;
    orphanCacheDir: string;
    tsconfig: string;
    projectRoot: string;
    systemProjectRoots?: readonly string[];
    canChange?: (directory: string) => boolean;
    plugins: false | undefined;
    execArgv?: readonly string[];
    unref?: boolean;
    environment: (manifest: string) => NodeJS.ProcessEnv;
  }): StopHandle {
    const noop = (): StopHandle =>
      Object.assign(async () => undefined, { sync: () => undefined });
    // A prebuild worker never spawns nested prebuild workers even when the
    // inherited NODE_OPTIONS preloads `ttsc/register` alongside a `.ts` module.
    if (process.env.TTSX_RUNTIME_PREBUILD === "1") return noop();
    if (props.canChange?.(props.store) === false) return noop();
    const projects = selectProjects(props);
    const manifest = path.join(props.runDir, "prebuild-manifest.json");
    if (projects.length === 0) return noop();
    try {
      writeRuntimeManifest(
        manifest,
        {
          depCacheDir: path.join(props.runDir, "deps"),
          emitDir: path.join(props.runDir, "prebuild"),
          emittedSources: {},
          orphanCacheDir: props.orphanCacheDir,
          projectRoot: props.projectRoot,
          systemProjectRoots: props.systemProjectRoots,
          rootDir: props.projectRoot,
          ...(props.plugins === false ? { plugins: false } : {}),
        },
        props.canChange,
      );
    } catch {
      return noop();
    }
    const environment = props.environment(manifest);
    // A worker runs under the program's NODE_OPTIONS, which key its builds.
    // An inspector option there would make each worker open, or wait for, a
    // debugger of its own while the program waits on the worker's lock.
    if (/--(?:inspect|debug)/.test(environment.NODE_OPTIONS ?? ""))
      return noop();
    const workers: ChildProcess[] = [];
    const maxWorkers = Math.min(8, Math.max(4, os.availableParallelism()));
    const count = Math.min(maxWorkers, projects.length);
    for (let index = 0; index < count; ++index) {
      const assigned = projects.filter(
        (_project, position) => position % count === index,
      );
      try {
        const args = [
          path.join(__dirname, "..", "runtimeDependencyPrebuild.js"),
          // The worker follows this launcher and ends with it.
          String(process.pid),
          ...assigned,
        ];
        const trace = E2ETrace.begin(
          process.execPath,
          args,
          { cwd: props.projectRoot },
          "ttsx-dependency-prebuild",
        );
        const worker = ProcessTree.spawn(process.execPath, args, {
          cwd: props.projectRoot,
          env: { ...environment, TTSX_RUNTIME_PREBUILD: "1" },
          stdio: "ignore",
          windowsHide: true,
        });
        if (props.unref === true) worker.unref();
        E2ETrace.asynchronous(trace, worker);
        worker.on("error", () => undefined);
        workers.push(worker);
      } catch {
        /* The program builds this share itself. */
      }
    }
    return Object.assign(
      async () => {
        await Promise.all(workers.map(ProcessTree.stop));
      },
      {
        sync: () => {
          for (const worker of workers) ProcessTree.killSync(worker);
        },
      },
    );
  }

  /**
   * The projects to prebuild: the recorded list, including the empty list that
   * says the entry serves none, or every referenced project when no valid list
   * exists.
   */
  function selectProjects(props: Parameters<typeof start>[0]): string[] {
    const recorded = readRecord(props);
    return (
      recorded ??
      workspaceReferenceDependencies(
        props.tsconfig,
        props.execArgv ?? process.execArgv,
        process.env.NODE_OPTIONS,
      )
    ).filter((project) => path.isAbsolute(project) && fs.existsSync(project));
  }

  /** The recorded list of one entry, or undefined without a valid one. */
  function readRecord(
    props: Parameters<typeof start>[0],
  ): string[] | undefined {
    try {
      const record = recordFile(props.store, props.tsconfig, props.plugins);
      let text: string;
      if (props.systemProjectRoots === undefined)
        text = fs.readFileSync(record, "utf8");
      else {
        const descriptor = openHint(record, false);
        try {
          text = fs.readFileSync(descriptor, "utf8");
        } finally {
          fs.closeSync(descriptor);
        }
      }
      const recorded: unknown = JSON.parse(text);
      return Array.isArray(recorded) &&
        recorded.every((project) => typeof project === "string")
        ? recorded
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** The store record of one entry project's dependency projects. */
  function recordFile(
    store: string,
    tsconfig: string,
    plugins: false | undefined,
  ): string {
    return path.join(
      store,
      `${crypto
        .createHash("sha256")
        .update(`${tsconfig}\0${plugins === false ? "plain" : "plugins"}`)
        .digest("hex")}.dependencies.json`,
    );
  }
}
