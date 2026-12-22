import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../observer/createInputObserver";
import { hostDeclaresPolling } from "../transform/tracker/hostDeclaresPolling";
import type { TtscProjectRegistration } from "../transform/watch/TtscProjectRegistration";
import type { TtscWatchInput } from "../transform/watch/TtscWatchInput";
import type { HostWatchBridge } from "./HostWatchBridge";
import type { HostWatchBridgeOperations } from "./HostWatchBridgeOperations";
import { differingWatchInputs } from "./differingWatchInputs";
import { projectSignals } from "./projectSignals";
import { signalProjectRecordFile } from "./signalProjectRecordFile";

/**
 * Open the watch bridge for one watching build session: the adapter's own
 * observer of registered generation inputs, which asks the host to run the
 * modules a change reaches (samchon/ttsc#1388).
 *
 * A host's own watcher observes the compiler's inputs imprecisely, or not at
 * all, and each host differently: one never reports a created path or a
 * directory gaining an entry, one opens a watcher per registered path, one
 * loses a change that lands while it builds or before it records its baseline,
 * one fails a module on a dependency outside its root or reads a directory as a
 * file. The host is therefore handed no input at all, only files the adapter
 * moves (`projectSignals`), and the bridge observes the inputs with the
 * adapter's own bounded observer (`createInputObserver`): one project scope plus
 * at most 16 external ones, and a precise predicate re-check per event. Each
 * record is one owner of the observer (samchon/ttsc#1485).
 *
 * **Which modules a change owes a run.** The last successful generation knows
 * which modules an input reaches (`TtscProjectRegistration.affected`). Those
 * modules are owed a run, and so is every module whose last delivery failed.
 * All modules are owed one when no generation can answer: a root file appeared
 * or vanished, or nothing was delivered yet. A module that changed itself is
 * owed one too, but its host watches it, so the bridge only checks later that
 * it ran. A change that reaches no delivered module still runs one of them,
 * because only a new generation shows whether the change made the file reach
 * more modules than it did.
 *
 * A new generation is also compared with the one before it
 * (`differingWatchInputs`). A compile can read a change before the observer
 * reports it, and the modules delivered earlier are stale all the same.
 *
 * **When a run is answered.** A module's own registration answers it, provided
 * the generation it was delivered from has seen every change that reaches it
 * (samchon/ttsc#1423). Registering a generation proves its inputs against the
 * changes since its compile began, and an unproven one owes the run again.
 *
 * **When a signal moves again.** A host takes a file's state as its baseline at
 * a moment of its own choosing, which may lie after the move: Turbopack when it
 * processes the loader's result, Rspack when its watcher records the file's
 * time after a build, Rolldown after the build a change landed in. So a signal
 * moves again, with a delay that grows fourfold up to Node's timer maximum,
 * until its module runs. A host that reports the end of a build (`passes`) is
 * asked again only between two builds. A move inside a build would make the
 * host build once more for nothing (samchon/ttsc#2669). Whatever such a build
 * did not need is not asked for again: the host no longer holds that module, or
 * asks the bridge before it serves it.
 *
 * A module the host restored from its persistent cache was delivered by an
 * earlier process, so this one learns of it from its signal file. It moves once
 * per change that reaches it, without a later move, because another compiler of
 * the process may be the one that holds it.
 *
 * Worker processes that share modules (`pooled`) stop asking for a module once
 * any of them delivered it.
 *
 * The files stay when the bridge closes: a host with a persistent cache recorded
 * them as dependencies, and a build start proves the record against the disk
 * (`refreshProjectRecordFiles`).
 *
 * @param root The directory whose pinned scope observes the project.
 * @param operations Observer watch/poll/case capabilities and the retry timer,
 *   which do not replace native signal writes or the filesystem used to recheck
 *   input conditions.
 * @param polling The current host's polling declaration, including its active
 *   watch-session option. Standalone callers retain the environment default.
 * @param announce Told the absolute path of each file that moved, for a host
 *   whose watcher does not observe it, with a query that answers whether the
 *   run is still owed. Farm ignores every path below `node_modules`
 *   (`createFarmRecordUpdates`, samchon/ttsc#1942).
 * @param host What the host does with the files: `modules` when it depends on
 *   one signal per module, `passes` when it reports where each build begins and
 *   ends, `pooled` when several processes share its modules. A host without
 *   `modules` runs all modules, or asks `owes` for each, once the project's
 *   signal moves.
 * @evidence contracts/common.md#principled-implementation
 *   Every run is owed for a named reason, an input the generation says reaches
 *   the module, a failed delivery or an unprovable answer, and only a delivery
 *   proven against the changes since its compile settles it. A move proves
 *   neither watcher health nor delivery.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One observer owns input truth, and one table per project holds what is
 *   delivered and owed. Raising, moving, retrying and settling are separate
 *   steps every path shares.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Files the host was handed through its published channel move; no host
 *   method, cache or watcher is replaced. A matcher that throws reaches every
 *   module.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The sections state which modules run, what answers a run, when a signal
 *   moves again and why each host differs.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Records, signals and modules keep the native spelling the host gave them.
 *   Input identity and notification transport are delegated to the observer.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   A change asks the matcher once per delivered module, after one pass over
 *   the generation's graph, and writes one short file per module it reaches. A
 *   delivery of a registered generation costs a few lookups. Delays grow
 *   fourfold, which lowers the frequency of retries, not their total.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Deliveries of one generation share its registration while the input array
 *   and capture token are the same. Bridges of one process share the latest
 *   generation's matcher, so a compiler that delivered nothing yet need not run
 *   every module.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   A project keeps its modules, one timer and one generation's inputs, and a
 *   completed webpack compile drops the modules it no longer depends on. Close
 *   cancels the timers, drops all of it and disposes the observer.
 */
export function openHostWatchBridge(
  root: string,
  operations: Partial<HostWatchBridgeOperations> = {},
  polling: boolean = hostDeclaresPolling(process.env),
  announce?: (file: string, owed: () => boolean) => void,
  host: { modules?: boolean; passes?: boolean; pooled?: boolean } = {},
): HostWatchBridge {
  // Keyed by the record's absolute spelling, the one the observer reports its
  // owners under.
  const projects = new Map<string, BridgeProject>();
  const owner = {};
  const session = crypto.randomUUID();
  const later = operations.later ?? scheduleUnreferenced;
  let states = 0;
  let pass = 0;
  // Whether a host that reports both ends of a build is inside one.
  let building = false;
  let requiredSignalRecord: string | undefined;

  const nextState = (): string => `${session}:${++states}`;
  const projectOf = (record: string): BridgeProject => {
    let project = projects.get(record);
    if (project === undefined) {
      project = {
        anonymous: false,
        changed: NOTHING,
        modules: new Map(),
        owed: new Map(),
        privateStorage: false,
        signals: new Map(),
        watched: true,
      };
      projects.set(record, project);
    }
    return project;
  };
  const cancel = (project: BridgeProject): void => {
    project.timer?.cancel();
    project.timer = undefined;
  };
  const settle = (project: BridgeProject, key: string): void => {
    project.owed.delete(key);
    if (project.owed.size === 0) cancel(project);
  };

  /** Move one signal; a write that fails is tried again on the schedule. */
  const moveSignal = (
    project: BridgeProject,
    file: string,
    owed: () => boolean,
  ): void => {
    try {
      if (projectSignals.move(file, project.privateStorage))
        announce?.(file, owed);
    } catch {
      // The run stays owed.
    }
  };
  /** Move what makes the host run the modules `keys` name. */
  const move = (
    record: string,
    project: BridgeProject,
    keys: readonly string[],
  ): void => {
    if (keys.length === 0) return;
    if (keys.includes(EVERY)) {
      const owed = (): boolean => project.owed.has(EVERY);
      if (
        signalProjectRecordFile(
          record,
          project.privateStorage,
          requiredSignalRecord === record,
        )
      ) {
        announce?.(record, owed);
        announce?.(projectSignals.ofProject(record), owed);
      }
    } else if (host.modules !== true)
      moveSignal(
        project,
        projectSignals.ofProject(record),
        () => project.owed.size !== 0,
      );
    else
      for (const key of keys) {
        const module = project.modules.get(key);
        if (module !== undefined)
          moveSignal(project, module.signal, () => project.owed.has(key));
      }
  };
  const schedule = (
    record: string,
    project: BridgeProject,
    delay: number,
  ): void => {
    cancel(project);
    if (building || project.owed.size === 0) return;
    const timer = later(() => {
      if (project.timer !== timer) return;
      for (const key of [...project.owed.keys()]) {
        const signal =
          key === EVERY
            ? projectSignals.ofProject(record)
            : project.modules.get(key)?.signal;
        // A deleted module has no run left to answer with.
        if (signal === undefined || (key !== EVERY && !fs.existsSync(key))) {
          project.modules.delete(key);
          project.owed.delete(key);
        } else if (host.pooled === true && projectSignals.acknowledged(signal))
          project.owed.delete(key);
      }
      move(record, project, [...project.owed.keys()]);
      schedule(record, project, Math.min(delay * 4, MAX_TIMER_DELAY_MS));
    }, delay);
    project.timer = timer;
  };

  /**
   * Owe a run to `modules`, and to `changed` ones that their host watches
   * itself, and move the signals of the ones not owed one already.
   */
  const owe = (
    record: string,
    project: BridgeProject,
    modules: Iterable<string>,
    changed: readonly string[] = [],
    restored: readonly string[] = [],
  ): void => {
    let settled = false;
    const take = (key: string): boolean => {
      const module = project.modules.get(key);
      if (module !== undefined) {
        module.state = nextState();
        settled ||= module.settledIn === pass;
      }
      const fresh = !project.owed.has(key);
      project.owed.set(key, pass);
      return fresh;
    };
    const reached = [...modules];
    const fresh = reached.filter(take);
    for (const key of changed) take(key);
    // A host that runs or asks for every module in each build needs no signal
    // for one it has still to reach in this build, or in the build that the
    // changed module it watches is about to start.
    const waits =
      host.modules !== true && (building ? !settled : changed.length !== 0);
    if (!waits) {
      move(record, project, fresh);
      for (const file of restored) moveSignal(project, file, () => true);
    }
    if (!project.watched) {
      // No watcher of this host observes the project. A compile that comes to
      // depend on it reads the move through its cache's snapshot.
      project.owed.clear();
      cancel(project);
    } else if (!waits && reached.length !== 0)
      schedule(record, project, FIRST_SIGNAL_DELAY_MS);
    else if (project.timer === undefined)
      schedule(record, project, CHANGED_MODULE_DELAY_MS);
  };

  /** The delivered modules `reaches` holds for, and the files of restored ones. */
  const select = (
    record: string,
    project: BridgeProject,
    reaches: (module: string) => boolean,
    reachesRestored?: (module: string) => boolean,
  ): { modules: string[]; restored: string[] } => {
    const modules: string[] = [];
    for (const [key, module] of project.modules)
      if (module.failed || reaches(key)) modules.push(key);
    const files: string[] = [];
    if (reachesRestored !== undefined && host.modules === true) {
      projectSignals.list(record, project.signals);
      for (const [file, module] of project.signals)
        if (
          module === undefined ||
          (!project.modules.has(module) && reachesRestored(module))
        )
          files.push(file);
    }
    return { modules, restored: files };
  };

  /** Hear that `files` changed, or, without them, the project's membership. */
  const raise = (record: string, files?: ReadonlySet<string>): void => {
    const project = projects.get(record);
    if (project === undefined) return;
    const affected =
      project.good?.affected ?? GENERATIONS.get(record)?.affected;
    const changed = [...(files ?? [])].filter((file) =>
      project.modules.has(file),
    );
    if (
      files === undefined ||
      affected === undefined ||
      project.anonymous ||
      requiredSignalRecord === record
    ) {
      project.changed = undefined;
      owe(record, project, [EVERY, ...project.modules.keys()], changed);
      return;
    }
    // A new set each time: the matcher remembers its answer by the set.
    if (project.changed !== undefined)
      project.changed = new Set([...project.changed, ...files]);
    const reaches = (module: string): boolean =>
      reachedBy(affected, module, files);
    const { modules, restored } = select(record, project, reaches, reaches);
    if (modules.length === 0 && changed.length === 0) {
      const [any] = project.modules.keys();
      if (any !== undefined) modules.push(any);
    }
    if (modules.length + changed.length + restored.length !== 0)
      owe(record, project, modules, changed, restored);
  };

  const observer = createInputObserver(
    ({ invalidate, reload, reloadInputs }) => {
      for (const record of reload) raise(record, reloadInputs?.get(record));
      for (const record of invalidate) raise(record);
    },
    operations,
    true,
  );
  observer.open(root, polling);
  return {
    begin: () => {
      pass += 1;
      if (host.passes === true) {
        building = true;
        for (const project of projects.values()) cancel(project);
      }
      return observer.begin();
    },
    changed(file) {
      const input = path.resolve(file);
      for (const [record, project] of projects)
        if (project.inputs?.some((entry) => path.resolve(entry.file) === input))
          raise(record, new Set([input]));
    },
    close: async () => {
      for (const project of projects.values()) cancel(project);
      projects.clear();
      building = false;
      for (const [record, generation] of GENERATIONS)
        if (generation.owner === owner) GENERATIONS.delete(record);
      await observer.dispose();
    },
    compiled(depends, completed = true) {
      building = false;
      for (const [record, project] of projects) {
        if (depends !== undefined) {
          project.watched =
            depends(projectSignals.ofProject(record)) || depends(record);
          for (const [key, module] of project.modules)
            if (!depends(module.signal)) {
              project.modules.delete(key);
              project.owed.delete(key);
            }
          if (!project.watched) project.owed.clear();
        } else if (completed)
          for (const [key, owedIn] of project.owed)
            if (owedIn !== pass) project.owed.delete(key);
        // A build that failed is not repeated for what it already knew.
        if (completed || [...project.owed.values()].includes(pass))
          schedule(record, project, FIRST_SIGNAL_DELAY_MS);
        else cancel(project);
      }
    },
    owes(record, module) {
      if (record === undefined)
        return [...projects.values()].some((project) => project.owed.size !== 0);
      const project = projects.get(path.resolve(record));
      if (module === undefined)
        return project !== undefined && project.owed.size !== 0;
      const delivered = project?.modules.get(path.resolve(module.file));
      if (delivered === undefined || delivered.state !== module.state)
        return true;
      // The host serves the module from its cache on this answer.
      delivered.settledIn = pass;
      return false;
    },
    register(
      file,
      inputs,
      failed = false,
      startedAt,
      privateStorage = false,
      requiredSignal = false,
      delivery,
    ) {
      const record = path.resolve(file);
      const project = projectOf(record);
      const key = delivery === undefined ? EVERY : path.resolve(delivery.file);
      let module: BridgeModule | undefined;
      if (delivery !== undefined) {
        module = {
          failed,
          settledIn: pass,
          signal: delivery.signal,
          state: project.modules.get(key)?.state ?? nextState(),
        };
        project.modules.set(key, module);
        project.signals.set(delivery.signal, key);
        project.watched = true;
      } else if (startedAt !== undefined) project.anonymous = true;
      const answer = (): string | undefined => {
        if (module === undefined || project.owed.has(key)) return undefined;
        if (host.pooled === true) projectSignals.acknowledge(module.signal);
        return module.state;
      };

      // Deliveries with the same immutable input population and pass reuse
      // the established observation. A generation whose later module adds
      // selection inputs publishes a new array, which must update coverage
      // rather than being mistaken for another identical delivery.
      if (
        !failed &&
        project.inputs === inputs &&
        project.startedAt === startedAt &&
        project.privateStorage === privateStorage
      ) {
        if (module === undefined) return undefined;
        const { changed } = project;
        const affected = project.good?.affected;
        if (
          changed === undefined ||
          (changed.size !== 0 &&
            (affected === undefined || reachedBy(affected, key, changed)))
        ) {
          // Delivered from a state that a change heard since has left.
          if (!project.owed.has(key)) owe(record, project, [key]);
        } else settle(project, key);
        return answer();
      }

      const previous = project.good;
      const first = GENERATIONS.get(record)?.inputs !== inputs;
      project.inputs = inputs;
      project.startedAt = startedAt;
      project.privateStorage = privateStorage;
      // What the restored modules were told already: these inputs, or all.
      const heard = project.owed.has(EVERY) ? undefined : project.changed;
      project.changed = NOTHING;
      settle(project, EVERY);
      settle(project, key);
      if (!failed) {
        project.good = {
          affected: delivery?.affected ?? previous?.affected,
          inputs,
        };
        if (delivery?.affected !== undefined)
          GENERATIONS.set(record, {
            affected: delivery.affected,
            inputs,
            owner,
          });
      }
      // The delivery being registered answers what its module was owed. If it
      // read a state a change since `startedAt` has left, the replacement finds
      // that at once and owes the run again.
      if (requiredSignal) requiredSignalRecord = record;
      try {
        observer.replace(record, inputs, failed, startedAt);
      } finally {
        if (requiredSignal) requiredSignalRecord = undefined;
      }
      if (!failed && delivery !== undefined) {
        // Modules delivered earlier, from states this generation has left.
        const moved =
          previous === undefined
            ? NOTHING
            : differingWatchInputs(
                previous.affected === undefined
                  ? previous.inputs.filter(
                      (input) => input.evidence?.state?.codec !== "membership",
                    )
                  : previous.inputs,
                inputs,
              );
        const matchers = [previous?.affected, delivery.affected].filter(
          (matcher) => matcher !== undefined,
        );
        const reaching =
          (inputs: ReadonlySet<string> | undefined) =>
          (other: string): boolean =>
            inputs === undefined ||
            (inputs.size !== 0 &&
              (matchers.length === 0 ||
                matchers.some((matcher) => reachedBy(matcher, other, inputs))));
        const untold =
          moved && new Set([...moved].filter((input) => !heard?.has(input)));
        const stale = select(
          record,
          project,
          reaching(moved),
          // Another compiler of this process that registered this generation
          // already moved the restored ones.
          first && heard !== undefined && untold?.size !== 0
            ? reaching(untold)
            : undefined,
        );
        const modules = stale.modules.filter(
          (other) => other !== key && !project.owed.has(other),
        );
        if (modules.length + stale.restored.length !== 0)
          owe(record, project, modules, [], stale.restored);
      }
      if (host.pooled === true && !project.owed.has(EVERY))
        projectSignals.acknowledge(projectSignals.ofProject(record));
      return answer();
    },
  };
}

/** A module this bridge saw delivered. */
interface BridgeModule {
  /** Whether its last delivery carried a failed generation. */
  failed: boolean;

  /** The last pass it was delivered or served from the host's cache in. */
  settledIn: number;

  /** The file that runs it (`projectSignals.ofModule`). */
  signal: string;

  /** Replaced each time a change owes it a run. */
  state: string;
}

/** What the bridge knows of one record's project. */
interface BridgeProject {
  /** A delivery named no module, so only the record can run it. */
  anonymous: boolean;

  /** The inputs heard to change since the registration; `undefined` for all. */
  changed: ReadonlySet<string> | undefined;

  /** The last successful generation, or a record's inputs before the first. */
  good?: {
    affected: TtscProjectRegistration["affected"];
    inputs: readonly TtscWatchInput[];
  };

  /** What the observer was last given, and the pass token it was given with. */
  inputs?: readonly TtscWatchInput[];
  startedAt?: number | undefined;

  modules: Map<string, BridgeModule>;

  /** Each run owed, a module's or {@link EVERY}, with the pass that owed it. */
  owed: Map<string, number>;

  privateStorage: boolean;

  /** Every known module signal, with the module it runs. */
  signals: Map<string, string | undefined>;

  timer?: { cancel(): void } | undefined;

  /** Whether the host's last compile depended on the project. */
  watched: boolean;
}

/**
 * The latest generation each project's modules were delivered from, shared by
 * the bridges of this process: the compilers of one Next session each open one.
 */
const GENERATIONS = new Map<
  string,
  {
    affected: NonNullable<TtscProjectRegistration["affected"]>;
    inputs: readonly TtscWatchInput[];
    owner: object;
  }
>();

/** The key of a run owed to the whole project. No module has an empty path. */
const EVERY = "";

const NOTHING: ReadonlySet<string> = new Set();

/**
 * How long a signal waits before its second move, in milliseconds: long enough
 * for a host that heard the first to begin running the modules.
 */
const FIRST_SIGNAL_DELAY_MS = 50;

/**
 * How long a module that changed itself may take to run before its signal moves
 * too. Its host watches it, and debounces its own events first.
 */
const CHANGED_MODULE_DELAY_MS = 1_000;

/** The longest delay a Node timer takes as given, in milliseconds. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/** A matcher that cannot answer reaches the module. */
function reachedBy(
  affected: NonNullable<TtscProjectRegistration["affected"]>,
  module: string,
  changed: ReadonlySet<string>,
): boolean {
  try {
    return affected(module, changed);
  } catch {
    return true;
  }
}

/** A Node timer that does not keep a finished host process alive. */
function scheduleUnreferenced(
  callback: () => void,
  delay: number,
): { cancel(): void } {
  const timer = setTimeout(callback, delay).unref();
  return { cancel: () => clearTimeout(timer) };
}
