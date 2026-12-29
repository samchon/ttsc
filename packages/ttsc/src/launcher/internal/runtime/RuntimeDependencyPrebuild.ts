import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { E2ETrace } from "../../../internal/E2ETrace";
import { recordCacheFileUse } from "../../../plugin/internal/source/recordCacheFileUse";
import { ProcessTree } from "../../../system/process/ProcessTree";
import { readDependencyHints } from "./readDependencyHints";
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
 * the runtime build store, keyed by the entry, its project and its plugin
 * policy. The next run starts parallel worker processes (four on up to
 * four-core hosts, scaling up to eight on wider hosts) for the listed projects
 * as soon as it compiles; when no prior list exists yet, the first run seeds
 * from transitive workspace `references` whose packages expose TypeScript under
 * the active Node export conditions (samchon/ttsc#2122). Each worker builds or
 * adopts its projects through the same per-run dependency cache, lock and store
 * as the program, which then finds each ready or waits for the worker holding
 * its lock. Starting them only after the entry build was measured to double the
 * cost of a run whose edit reached both the entry and a dependency. A worker's
 * cache decisions are speculative, so it reports them apart from the program's
 * own (`RuntimeBuildExplanation.speculative`), and a run whose entry build
 * fails stops its workers.
 *
 * WARNING (samchon/ttsc#2200): a run whose builds are all stored must start no
 * worker. Up to eight Node processes that only restore what the program would
 * restore itself cost more processor time than the program's whole start. So
 * {@link defer} starts them at the first compile: the entry project's, or that
 * of a listed dependency, which the program's process reports ({@link request})
 * before it compiles.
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

  /** File in a run directory listing the dependency projects it compiles. */
  export const REQUESTED_FILENAME = "dependency-compiles.txt";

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
   * @evidence contracts/portability.md#os-neutral-implementation One native path per line. Paths containing line breaks use JSON string escaping.
   * @evidence contracts/performance.md#efficient-algorithms One small append.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Noting is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The file lives in the run directory and goes with it.
   */
  export function note(
    runDir: string,
    tsconfig: string,
    canChange?: (directory: string) => boolean,
  ): void {
    appendHint(path.join(runDir, USED_FILENAME), tsconfig, canChange);
  }

  /**
   * Tell the launcher that a process of this run is about to compile
   * `tsconfig`'s project, which no stored build answers. The launcher then
   * starts the workers for the other listed projects ({@link defer}), while the
   * caller is blocked in its own compile.
   *
   * @param runDir The run directory, which the launcher watches.
   * @param tsconfig The project's config.
   * @param canChange Current directory qualification for a system run.
   * @evidence contracts/common.md#principled-implementation The process that compiles is the only one that knows it, and the launcher is the only owner of the workers, so one names the project and the other decides.
   * @evidence contracts/common.md#clear-and-simple-design One append, as for a note.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed append only loses the parallel start; the program still builds each project itself.
   * @evidence contracts/common.md#meaningful-documentation The prose states who asks, who answers and what happens meanwhile.
   * @evidence contracts/portability.md#os-neutral-implementation Requests and notes use the same escaping for line breaks in native paths.
   * @evidence contracts/performance.md#efficient-algorithms One small append per compile of a dependency project.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Asking is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The file lives in the run directory and goes with it.
   */
  export function request(
    runDir: string,
    tsconfig: string,
    canChange?: (directory: string) => boolean,
  ): void {
    appendHint(path.join(runDir, REQUESTED_FILENAME), tsconfig, canChange);
  }

  /** Append one line to a hint file of a run; a failure only loses the hint. */
  function appendHint(
    file: string,
    project: string,
    canChange?: (directory: string) => boolean,
  ): void {
    try {
      // Absolute native paths never start with a quote. Keep ordinary names
      // readable and encode any embedded line break inside one frame (#3245).
      const line = /[\r\n]/.test(project) ? JSON.stringify(project) : project;
      if (canChange === undefined) fs.appendFileSync(file, line + "\n");
      else if (canChange(path.dirname(file))) {
        const descriptor = openHint(file, true);
        try {
          fs.appendFileSync(descriptor, line + "\n");
        } finally {
          fs.closeSync(descriptor);
        }
      }
    } catch {
      /* The project is built at its first import. */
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
   * WARNING (samchon/ttsc#2204): the entry is part of the record's name. Two
   * entries of one config, such as a server and its test runner, reach
   * different projects, and under one name each run replaced the other's list.
   *
   * An equal record stays in place and only its use is recorded, so an
   * unchanged run writes no list (samchon/ttsc#2459).
   *
   * @param props.runDirs The run directories whose processes noted projects.
   * @param props.completed Whether the program ended by itself. An interrupted
   *   program may have reached only a subset of its dependencies.
   * @param props.store The runtime build store.
   * @param props.entry The entry, in the physical spelling the runtime loads.
   * @param props.tsconfig The entry project's config.
   * @param props.plugins The run's plugin policy.
   * @param props.canChange Current directory qualification for system storage.
   * @evidence contracts/common.md#principled-implementation The record holds the sorted distinct projects of this run, replacing the same entry's previous run's; an empty one states that a completed program served none.
   * @evidence contracts/common.md#clear-and-simple-design One read per run directory and at most one atomic write.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An interruption, unreadable note or incomplete frame preserves the previous record.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to call it.
   * @evidence contracts/portability.md#os-neutral-implementation Native read, write and rename within the store.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the notes, then sorting only the distinct names. An interrupted run reads nothing.
   * @evidence contracts/performance.md#reuse-equivalent-work A record that already holds this list is kept.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One record per entry and policy. Failed publication attempts remove their own staging file while the directory remains qualified. Native cleanup errors can leave it for collection.
   */
  export function remember(props: {
    runDirs: readonly string[];
    completed: boolean;
    store: string;
    entry: string;
    tsconfig: string;
    plugins: false | undefined;
    canChange?: (directory: string) => boolean;
  }): void {
    if (!props.completed) return;
    try {
      const served = new Set<string>();
      for (const runDir of props.runDirs) {
        if (props.canChange?.(runDir) === false) return;
        for (const line of readHints(
          path.join(runDir, USED_FILENAME),
          props.canChange !== undefined,
        ))
          served.add(line);
      }
      const projects = [...served].sort();
      if (props.canChange?.(props.store) === false) return;
      const record = recordFile(props);
      const recorded = readRecord(record, props.canChange !== undefined);
      if (
        recorded?.length === projects.length &&
        recorded.every((project, index) => project === projects[index])
      ) {
        recordCacheFileUse(record);
        return;
      }
      const temporary = `${record}.${process.pid}.${crypto.randomUUID()}.tmp`;
      fs.mkdirSync(props.store, { recursive: true });
      const descriptor = fs.openSync(temporary, "wx");
      try {
        try {
          fs.writeFileSync(descriptor, JSON.stringify(projects));
        } finally {
          fs.closeSync(descriptor);
        }
        if (props.canChange?.(props.store) === false) return;
        fs.renameSync(temporary, record);
      } catch (error) {
        if (props.canChange?.(props.store) !== false) fs.unlinkSync(temporary);
        throw error;
      }
    } catch {
      /* Without a record the next run builds dependencies as they load. */
    }
  }

  /** A missing hint file means no process reported a project. */
  function readHints(
    hint: string,
    guarded: boolean,
    cursor?: Parameters<typeof readDependencyHints>[1],
  ): string[] {
    if (fs.lstatSync(hint, { throwIfNoEntry: false }) === undefined) return [];
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);
    const descriptor = guarded
      ? openHint(hint, false)
      : fs.openSync(hint, flags);
    try {
      return readDependencyHints(descriptor, cursor);
    } finally {
      fs.closeSync(descriptor);
    }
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
   * The workers of one run before anything in it compiled ({@link defer}).
   * Calling it stops them, started or not.
   *
   * @evidence contracts/common.md#principled-implementation Both reports a run can make, its entry's compile and a dependency's, reach one owner of its workers.
   * @evidence contracts/common.md#clear-and-simple-design It adds the two ways to start to the handle that stops.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The interface exposes no way to start workers twice.
   * @evidence contracts/common.md#meaningful-documentation Each member states when it starts workers.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface declaration carries no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface declaration chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface declaration coordinates no shared work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface declaration owns no resource; defer owns the watch and the workers.
   */
  export interface Deferred extends StopHandle {
    /**
     * Start the workers, unless this run already started or stopped them: the
     * entry project compiles, or `dependency` does and the entry's list names
     * it.
     *
     * @evidence contracts/common.md#principled-implementation One report starts the workers of the run, and later reports find them started or stopped.
     * @evidence contracts/common.md#clear-and-simple-design The optional dependency alone tells an entry compile from a dependency compile.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A dependency the list does not name starts no guessed work.
     * @evidence contracts/common.md#meaningful-documentation States both reports that start workers and when neither does.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation Member signature carries no native operation.
     * @evidenceExclude contracts/performance.md#efficient-algorithms Member signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Member signature coordinates no shared work; defer keeps the one start.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Member signature holds no resource.
     */
    compile: (dependency?: string) => void;

    /**
     * Start them for the first listed project a process {@link request}s.
     *
     * @evidence contracts/common.md#principled-implementation Processes below the run report through requests, which this member turns into the same single start.
     * @evidence contracts/common.md#clear-and-simple-design One call without arguments begins to listen.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a listed project that a process requested starts workers.
     * @evidence contracts/common.md#meaningful-documentation States which event starts the workers.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation Member signature carries no native operation.
     * @evidenceExclude contracts/performance.md#efficient-algorithms Member signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Member signature coordinates no shared work.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Member signature holds no resource; defer owns and closes the watch.
     */
    listen: () => void;
  }

  /**
   * Prepare the workers of one run and start them at its first compile, so a
   * run that finds every build stored starts none (samchon/ttsc#2200).
   *
   * An entry that compiles can have moved any dependency too, so its report
   * starts workers for the whole list. A listed dependency that compiles is
   * built by the process that reports it, and its dependents usually miss with
   * it, so workers start for the listed projects the run has not served yet. A
   * dependency the list does not name says nothing about the listed ones and
   * starts none.
   *
   * A ttsx program's processes start no worker themselves, because only the
   * launcher outlives the workers and joins them before it removes the run
   * directory. They write their report into the run directory, which the
   * launcher watches while the list names a project. A lost event costs only
   * the parallel start. Under `ttsc/register` the program's process owns the
   * workers and reports to its own handle.
   *
   * @param props The same members as {@link start} takes.
   * @returns The handle that starts and stops the run's workers.
   * @evidence contracts/common.md#principled-implementation A miss of the run is the evidence that builds moved, so the first one starts the workers and a run without one starts none.
   * @evidence contracts/common.md#clear-and-simple-design One closure holds the list, the watch and the workers of one run; start and its handle stay as they are.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The launcher answers a filesystem event rather than polling, and a refused watch leaves every build to the program.
   * @evidence contracts/common.md#meaningful-documentation The prose states what each report means and why the launcher starts the workers.
   * @evidence contracts/portability.md#os-neutral-implementation Node's directory watch on the run's own directory, whose event names its file or nothing; the watch closes before the directory goes, and ends where Windows tells that something else removed it.
   * @evidence contracts/performance.md#efficient-algorithms One record read and at most one active watch per run. Each event reads only the suffix after the last complete request, including any unfinished frame.
   * @evidence contracts/performance.md#reuse-equivalent-work The first dependency lookup indexes the listed projects. Every later request uses the same set until workers start or the run stops.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The unreferenced watch ends at the first start or at the stop, and a stopped run starts no worker any more.
   */
  export function defer(
    props: Omit<Parameters<typeof start>[0], "projects">,
  ): Deferred {
    const guarded = props.canChange !== undefined;
    let listed: string[] | undefined;
    let members: Set<string> | undefined;
    let workers: StopHandle | undefined;
    let watch: fs.FSWatcher | undefined;
    const list = (): string[] => (listed ??= selectProjects(props));
    const unwatch = (): void => {
      watch?.close();
      watch = undefined;
    };
    const compile = (dependency?: string): void => {
      if (workers !== undefined) return;
      if (dependency !== undefined) {
        members ??= new Set(list());
        if (!members.has(dependency)) return;
      }
      unwatch();
      const served = new Set<string>();
      if (dependency !== undefined) {
        served.add(dependency);
        try {
          for (const project of readHints(
            path.join(props.runDir, USED_FILENAME),
            guarded,
          ))
            served.add(project);
        } catch {
          /* A worker finds what the program served in the run's cache. */
        }
      }
      workers = start({
        ...props,
        projects: list().filter((project) => !served.has(project)),
      });
      members = listed = undefined;
    };
    const stopped = (): StopHandle => {
      unwatch();
      members = listed = undefined;
      return (workers ??= idle());
    };
    return Object.assign(() => stopped()(), {
      sync: () => stopped().sync(),
      compile,
      listen: () => {
        if (workers !== undefined || watch !== undefined || list().length === 0)
          return;
        const requested = path.join(props.runDir, REQUESTED_FILENAME);
        const cursor = { offset: 0 };
        try {
          watch = fs.watch(
            props.runDir,
            { persistent: false },
            (_event, name) => {
              // Windows names the directory by its full path once it is gone,
              // without end until the watch closes (nodejs/node#61398).
              if (name === path.toNamespacedPath(props.runDir))
                return unwatch();
              if (name !== null && name !== REQUESTED_FILENAME) return;
              try {
                for (const project of readHints(requested, guarded, cursor)) {
                  compile(project);
                  if (workers !== undefined) break;
                }
              } catch {
                /* The program builds its dependencies itself. */
              }
            },
          );
          watch.on("error", unwatch);
        } catch {
          unwatch();
          /* The program builds its dependencies itself. */
        }
      },
    });
  }

  /** The handle of a run without workers. */
  function idle(): StopHandle {
    return Object.assign(async () => undefined, { sync: () => undefined });
  }

  /**
   * Start building the projects the last run of this entry served — or, when no
   * valid list is recorded, the transitive workspace `references` exposing
   * TypeScript under the active Node conditions — or return a no-op when none
   * apply. A recorded empty list is the answer that the entry serves none, so
   * it starts nothing (samchon/ttsc#2158). Called when the run first compiles
   * ({@link defer}).
   *
   * @param props.runDir The run directory, which holds the run's dependency
   *   cache.
   * @param props.store The runtime build store.
   * @param props.orphanCacheDir The run's orphan store, whose parent names the
   *   run's cache root to the workers, so they build into and look up in the
   *   program's store.
   * @param props.entry The entry, in the physical spelling the runtime loads.
   * @param props.tsconfig The entry project's config.
   * @param props.projects The projects to build, instead of the entry's list.
   * @param props.projectRoot The entry project's root.
   * @param props.systemProjectRoots Consumer boundaries of a system cache.
   * @param props.canChange Current directory qualification for system storage.
   * @param props.plugins The run's plugin policy.
   * @param props.execArgv Node `execArgv` used to read active `--conditions`
   *   for first-run reference seeding (defaults to `process.execArgv`).
   * @param props.unref When true, unref spawned workers so in-process hosts
   *   like `ttsc/register` do not hang awaiting background workers at exit.
   * @param props.processors Processors of the host (defaults to what Node
   *   reports).
   * @param props.system The operating system the workers are asked of
   *   (`ProcessTree`).
   * @param props.environment The environment the program will run under, for
   *   the worker manifest named.
   * @param props.inherited The environment this process started with, which
   *   marks a worker and carries further conditions (defaults to
   *   `process.env`).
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
    entry: string;
    tsconfig: string;
    projects?: readonly string[];
    projectRoot: string;
    systemProjectRoots?: readonly string[];
    canChange?: (directory: string) => boolean;
    plugins: false | undefined;
    execArgv?: readonly string[];
    unref?: boolean;
    processors?: number;
    system?: ProcessTree.System;
    environment: (manifest: string) => NodeJS.ProcessEnv;
    inherited?: NodeJS.ProcessEnv;
  }): StopHandle {
    const projects = props.projects ?? selectProjects(props);
    const manifest = path.join(props.runDir, "prebuild-manifest.json");
    if (projects.length === 0) return idle();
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
      return idle();
    }
    const environment = props.environment(manifest);
    // A worker runs under the program's NODE_OPTIONS, which key its builds.
    // An inspector option there would make each worker open, or wait for, a
    // debugger of its own while the program waits on the worker's lock.
    if (/--(?:inspect|debug)/.test(environment.NODE_OPTIONS ?? ""))
      return idle();
    const workers: ChildProcess[] = [];
    const maxWorkers = Math.min(
      8,
      Math.max(4, props.processors ?? os.availableParallelism()),
    );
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
        const worker = ProcessTree.spawn(
          process.execPath,
          args,
          {
            cwd: props.projectRoot,
            env: { ...environment, TTSX_RUNTIME_PREBUILD: "1" },
            stdio: "ignore",
            windowsHide: true,
          },
          props.system,
        );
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
        await Promise.all(
          workers.map((worker) => ProcessTree.stop(worker, props.system)),
        );
      },
      {
        sync: () => {
          for (const worker of workers)
            ProcessTree.killSync(worker, props.system);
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
    // A prebuild worker never spawns nested prebuild workers even when the
    // inherited NODE_OPTIONS preloads `ttsc/register` alongside a `.ts` module.
    const inherited = props.inherited ?? process.env;
    if (inherited.TTSX_RUNTIME_PREBUILD === "1") return [];
    if (props.canChange?.(props.store) === false) return [];
    const recorded = readRecord(
      recordFile(props),
      props.systemProjectRoots !== undefined,
    );
    return (
      recorded ??
      workspaceReferenceDependencies(
        props.tsconfig,
        props.execArgv ?? process.execArgv,
        inherited.NODE_OPTIONS,
      )
    ).filter((project) => path.isAbsolute(project) && fs.existsSync(project));
  }

  /** The list a record holds, or undefined without a valid one. */
  function readRecord(record: string, guarded: boolean): string[] | undefined {
    try {
      let text: string;
      if (!guarded) text = fs.readFileSync(record, "utf8");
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

  /** The store record of one entry's dependency projects. */
  function recordFile(
    props: Pick<
      Parameters<typeof start>[0],
      "store" | "entry" | "tsconfig" | "plugins"
    >,
  ): string {
    return path.join(
      props.store,
      `${crypto
        .createHash("sha256")
        .update(
          [
            props.tsconfig,
            props.entry,
            props.plugins === false ? "plain" : "plugins",
          ].join("\0"),
        )
        .digest("hex")}.dependencies.json`,
    );
  }
}
