import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CallbackScope } from "ttsc/internal/callback-scope";

import { createInputObserver } from "../observer/createInputObserver";
import { projectMembershipDigest } from "../transform/project/projectMembershipDigest";
import { projectMembershipMatches } from "../transform/project/projectMembershipMatches";
import { walkProjectInputs } from "../transform/project/walkProjectInputs";
import { hostDeclaresPolling } from "../transform/tracker/hostDeclaresPolling";
import { BoundedMap } from "../transform/utils/BoundedMap";
import type { TtscProjectRegistration } from "../transform/watch/TtscProjectRegistration";
import type { TtscWatchInput } from "../transform/watch/TtscWatchInput";
import { watchInputEvidenceMatchesDisk } from "../transform/watch/watchInputEvidenceMatchesDisk";
import type { HostWatchBridge } from "./HostWatchBridge";
import type { HostWatchBridgeOperations } from "./HostWatchBridgeOperations";
import { differingWatchInputs } from "./differingWatchInputs";
import { membershipRecordDigest } from "./membershipRecordDigest";
import { projectRecordWatchInputs } from "./projectRecordWatchInputs";
import { projectSignals } from "./projectSignals";
import { readProjectRecordFile } from "./readProjectRecordFile";
import { signalProjectRecordFile } from "./signalProjectRecordFile";
import { writeProjectRecordFile } from "./writeProjectRecordFile";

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
 * adapter's own bounded observer (`createInputObserver`): one project scope
 * plus at most 16 external ones, and a precise predicate re-check per event.
 * Each record is one owner of the observer (samchon/ttsc#1485).
 *
 * **Which modules a change owes a run.** The last successful generation knows
 * which modules an input reaches (`TtscProjectRegistration.affected`). Those
 * modules are owed a run, and so is every module whose last delivery failed.
 * All modules are owed one when no generation can answer, as before the first
 * delivery. A module that changed itself is owed one too, but its host watches
 * it, so the bridge only checks later that it ran. A change that reaches no
 * delivered module, a new root file included, still runs one of them, because
 * only a new generation shows whether the file reaches more modules than it
 * did: a global declaration reaches all. That run waits a second for a build
 * the host starts by itself, whose generation answers as well. A file that
 * vanished needs none, since the last generation knows what it reached.
 *
 * A change stays due until some generation has read it (samchon/ttsc#2841). If
 * a build ends without the module that was asked, whatever it was asked for,
 * the host does not hold it any more and another one takes over. A host that
 * reports no end of a build is asked for one more module at each retry. When no
 * bridge of the process has a module left, the project's signal moves, for the
 * modules that only a host's cache still holds.
 *
 * A new generation is also compared with the one before it
 * (`differingWatchInputs`). A compile can read a change before the observer
 * reports it, and the modules delivered earlier are stale all the same. So are
 * the modules that a change reaches only by the new graph, such as all of them
 * once a file declares a global.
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
 * A retry has no caller that could take an error. After one, nothing says what
 * was still told or observed, so every module is owed a run and the retries go
 * on.
 *
 * A module the host restored from its persistent cache was delivered by an
 * earlier process, so this one learns of it from its signal file. It moves once
 * per change that reaches it, without a later move, because another compiler of
 * the process may be the one that holds it.
 *
 * Worker processes that share modules (`pooled`) stop asking for a module once
 * any of them delivered it, and a worker that registers a generation passes
 * over the modules another one delivered from it.
 *
 * The files stay when the bridge closes: a host with a persistent cache
 * recorded them as dependencies, and a build start proves the record against
 * the disk (`refreshProjectRecordFiles`). Only the signal of a deleted module
 * goes, once its host has let go of the module.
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
 *   the generation's graph, lists the signals once, and writes one short file
 *   per module it reaches, or a single one if it reaches them all. A
 *   delivery of a registered generation costs a few lookups. A vanished file
 *   that reaches nothing costs a project walk instead of a compile. Delays grow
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
 *   completed webpack compile drops the modules it no longer depends on. The
 *   signal of a deleted module leaves the disk with it. Close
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
        delay: FIRST_SIGNAL_DELAY_MS,
        due: false,
        modules: new Map(),
        owed: new Map(),
        privateStorage: false,
        retries: new CallbackScope(() => goOn(record)),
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
  /** Drop a module its host no longer holds, and a deleted one's signal. */
  const forget = (project: BridgeProject, key: string): void => {
    const signal = project.modules.get(key)?.signal;
    project.modules.delete(key);
    project.owed.delete(key);
    if (signal === undefined || fs.existsSync(key)) return;
    projectSignals.discard(signal);
    project.signals.delete(signal);
  };

  /**
   * Move one signal; a write that fails is tried again on the schedule. A
   * signal of a delivered `module`, or of the project, whose name is then
   * empty, is created again if `ttsc clean` removed it from a running session.
   *
   * @returns False when the signal is there and refused to move.
   */
  const moveSignal = (
    project: BridgeProject,
    file: string,
    module: string | undefined,
    owed: () => boolean,
  ): boolean => {
    try {
      if (module !== undefined)
        projectSignals.ensure(file, module, project.privateStorage);
      if (projectSignals.move(file, project.privateStorage))
        announce?.(file, owed);
      return true;
    } catch {
      // The run stays owed.
      return false;
    }
  };
  /** Learn of the signals that other sessions and workers created meanwhile. */
  const list = (record: string, project: BridgeProject): void =>
    projectSignals.list(record, project.signals, () =>
      (project.inputs ?? [])
        .filter((input) => input.evidence?.missing === false)
        .map((input) => input.file),
    );
  /**
   * Move what makes the host run the modules `keys` name, and those of the
   * `restored` signals.
   *
   * If these are all the project's modules, its own signal runs the same ones
   * with one write (samchon/ttsc#2831). Every change lists the signals before
   * it moves any, and a delivery never asks for its own module, so an equal
   * count means all. Inside a build it would also run the modules this build
   * has still to reach once more.
   *
   * It moves as well when a module's own signal cannot, which another user may
   * have created: every such module depends on the project's too, and a
   * restored one is told only once.
   */
  const move = (
    record: string,
    project: BridgeProject,
    keys: readonly string[],
    restored: readonly string[] = [],
  ): void => {
    const count = keys.length + restored.length;
    if (count === 0) return;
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
      } else if (hasExistingPath(project.modules.keys()))
        moveSignal(project, projectSignals.ofProject(record), "", owed);
    } else if (
      host.modules !== true ||
      (!building && count > 1 && count === project.signals.size)
    )
      moveSignal(
        project,
        projectSignals.ofProject(record),
        "",
        () => restored.length !== 0 || project.owed.size !== 0,
      );
    else {
      let refused = false;
      for (const key of keys) {
        const module = project.modules.get(key)!;
        const owed = (): boolean => project.owed.has(key);
        if (!moveSignal(project, module.signal, key, owed)) refused = true;
      }
      for (const file of restored)
        if (!moveSignal(project, file, undefined, () => true)) refused = true;
      if (refused)
        moveSignal(project, projectSignals.ofProject(record), "", () => true);
    }
  };
  const schedule = (
    record: string,
    project: BridgeProject,
    delay: number,
  ): void => {
    cancel(project);
    // A host that is told of a change can close its bridge in return.
    if (projects.get(record) !== project) return;
    if (building || project.owed.size === 0) return;
    project.delay = delay;
    project.timer = later(() => {
      project.timer = undefined;
      project.retries.run("a retry of a signal", () =>
        retry(record, project, delay),
      );
    }, delay);
  };

  /** Move the signals of what is still owed, and wait longer the next time. */
  const retry = (
    record: string,
    project: BridgeProject,
    delay: number,
  ): void => {
    let answered: readonly TtscWatchInput[] | undefined;
    for (const key of [...project.owed.keys()]) {
      const signal =
        key === EVERY
          ? projectSignals.ofProject(record)
          : project.modules.get(key)?.signal;
      // A deleted module has no run left to answer with.
      if (signal === undefined || (key !== EVERY && !fs.existsSync(key)))
        forget(project, key);
      else if (
        project.probe?.modules.includes(key) !== true &&
        host.pooled === true &&
        projectSignals.acknowledged(signal)
      )
        project.owed.delete(key);
    }
    // Whoever compiled the changes also told the modules they reach.
    const probe = project.probe?.modules.some((key) => project.owed.has(key))
      ? project.probe
      : undefined;
    if (project.due && (probe !== undefined || !waits(project.owed.keys()))) {
      answered = recordedInputs(record, project.changed);
      if (answered !== undefined) endProbe(project);
      else if (probe !== undefined) askProbe(project, probe);
    }
    move(record, project, [...project.owed.keys()]);
    schedule(record, project, following(delay));
    handOn(record, project);
    // Last, because it can report a change at once, which owes runs anew.
    if (answered !== undefined) reobserve(record, project, answered);
  };
  /**
   * Go on after a retry that failed (#3879).
   *
   * Nothing moves here, since that may be what failed. The inputs are dropped,
   * so the next registration is compared with the disk although it can name the
   * same generation.
   */
  const goOn = (record: string): void => {
    const project = projects.get(record);
    if (project === undefined) return;
    project.inputs = undefined;
    project.probe = undefined;
    project.due = false;
    for (const module of project.modules.values()) module.state = nextState();
    for (const key of [EVERY, ...project.modules.keys()])
      project.owed.set(key, pass);
    // The retry may have started its next timer before it failed.
    if (project.timer === undefined)
      schedule(record, project, following(project.delay));
  };

  /** Some generation has read every change, so no probe has to run. */
  const endProbe = (project: BridgeProject): void => {
    for (const key of project.probe?.modules ?? []) project.owed.delete(key);
    project.probe = undefined;
    project.due = false;
  };
  /**
   * Stop serving the probe from the host's cache. Without a report on the end
   * of a build, a module the host dropped looks like a slow one, so each retry
   * asks another module too.
   */
  const askProbe = (
    project: BridgeProject,
    probe: NonNullable<BridgeProject["probe"]>,
  ): void => {
    if (!probe.asked) {
      probe.asked = true;
      for (const key of probe.modules)
        project.modules.get(key)!.state = nextState();
    } else if (host.passes !== true) {
      let next: [string, BridgeModule] | undefined;
      for (const entry of project.modules) {
        if (!project.owed.has(entry[0]) && fs.existsSync(entry[0])) {
          next = entry;
          break;
        }
      }
      if (next === undefined) return;
      next[1].state = nextState();
      probe.modules.push(next[0]);
      project.owed.set(next[0], pass);
    }
  };
  /** Raise a change again if nothing that is owed would still compile it. */
  const handOn = (record: string, project: BridgeProject): void => {
    if (!project.due || waits(project.owed.keys())) return;
    project.probe = undefined;
    raise(record, project.changed);
  };
  /** Whether a run of one of these modules can still come. */
  const waits = (keys: Iterable<string>): boolean => {
    for (const key of keys) {
      if (key === EVERY || fs.existsSync(key)) return true;
    }
    return false;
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
      if (project.probe?.modules.includes(key) === true)
        project.probe = undefined;
      project.owed.set(key, pass);
      return fresh;
    };
    const reached = [...modules];
    const fresh = reached.filter(take);
    for (const key of changed) take(key);
    // A host that runs or asks for every module in each build needs no signal
    // for one it has still to reach in this build, or in the build that the
    // changed module it watches is about to start.
    const comes =
      host.modules !== true && (building ? !settled : changed.length !== 0);
    if (!comes) move(record, project, fresh, restored);
    if (!project.watched) {
      // No watcher of this host observes the project. A compile that comes to
      // depend on it reads the move through its cache's snapshot.
      project.owed.clear();
      cancel(project);
    } else if (!comes && reached.length !== 0)
      schedule(record, project, FIRST_SIGNAL_DELAY_MS);
    else if (project.timer === undefined)
      schedule(record, project, CHANGED_MODULE_DELAY_MS);
  };

  /**
   * The delivered modules `reaches` holds for, and the files of restored ones.
   *
   * @param relist Whether signals may have been created since the last listing.
   */
  const select = (
    record: string,
    project: BridgeProject,
    reaches: (module: string) => boolean,
    reachesRestored?: (module: string) => boolean,
    relist = true,
  ): { modules: string[]; restored: string[] } => {
    const modules: string[] = [];
    for (const [key, module] of project.modules)
      if (module.failed || reaches(key))
        if (fs.existsSync(key)) modules.push(key);
        else forget(project, key);
    const files: string[] = [];
    if (reachesRestored !== undefined && host.modules === true) {
      if (relist) list(record, project);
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
  const raise = (
    record: string,
    files: ReadonlySet<string> = NOTHING,
  ): void => {
    const project = projects.get(record);
    if (project === undefined) return;
    const affected =
      project.good?.affected ?? GENERATIONS.get(record)?.affected;
    const changed: string[] = [];
    for (const file of files)
      if (project.modules.has(file)) changed.push(file);
      else if (host.modules === true && !fs.existsSync(file)) {
        // A deleted module that the host restored and nothing delivered.
        const signal = projectSignals.ofModule(record, file);
        projectSignals.discard(signal);
        project.signals.delete(signal);
      }
    const raiseAll = (): void => {
      project.changed = undefined;
      project.due = false;
      owe(record, project, [EVERY, ...project.modules.keys()], changed);
    };
    if (
      affected === undefined ||
      project.anonymous ||
      requiredSignalRecord === record
    ) {
      if (host.modules === true) list(record, project);
      raiseAll();
      return;
    }
    const before = project.changed;
    // A new set each time: the matcher remembers its answer by the set.
    if (project.changed !== undefined)
      project.changed = new Set([...project.changed, ...files]);
    const reaches = (module: string): boolean =>
      reachedBy(affected, module, files);
    const { modules, restored } = select(record, project, reaches, reaches);
    // Whatever is owed already brings the next generation too.
    const idle =
      modules.length === 0 && !waits(changed) && !waits(project.owed.keys());
    const answered = idle && observeWithout(record, project, files);
    if (answered) {
      project.changed = before && new Set(without(before, files));
      if (project.changed?.size === 0) project.due = false;
    } else project.due = true;
    let probe: string | undefined;
    if (idle && !answered) {
      for (const key of project.modules.keys()) {
        if (fs.existsSync(key)) {
          probe = key;
          break;
        }
      }
    }
    if (probe !== undefined) {
      // It waits as a changed module does: its host may be about to build. Its
      // output is no older than the others, so it is served until it is asked.
      project.owed.set(probe, pass);
      project.probe = { asked: false, modules: [probe] };
    } else if (idle && !answered) {
      // Another bridge asks one of its modules, whose compile tells the rest.
      if (
        !anyBridgeHolds(record) &&
        (host.modules !== true || project.signals.size !== 0)
      ) {
        raiseAll();
        return;
      }
      project.due = false;
    }
    if (
      probe !== undefined ||
      modules.length + changed.length + restored.length !== 0
    )
      owe(record, project, modules, changed, restored);
  };

  /**
   * Go on observing a project whose vanished `files` reach no module.
   *
   * The report ended their conditions and the membership's, and no compile
   * follows to register new ones. The last generation still names every module
   * a remaining file reaches.
   *
   * @returns False when the project may hold a file that generation lacks.
   */
  const observeWithout = (
    record: string,
    project: BridgeProject,
    files: ReadonlySet<string>,
  ): boolean => {
    if (files.size === 0 || hasExistingPath(files)) return false;
    const known = new Set(
      project.inputs?.map((input) => path.resolve(input.file)),
    );
    const inputs: TtscWatchInput[] = [];
    const walks: Parameters<typeof recordWithout>[2] = new Map();
    for (const input of project.inputs ?? []) {
      if (files.has(path.resolve(input.file))) continue;
      const state = input.evidence?.state;
      if (input.evidence === undefined || state?.codec !== "membership") {
        inputs.push(input);
        continue;
      }
      const walked = walkProjectInputs(input.file, undefined, state.policy);
      if (
        !walked.complete ||
        walked.files.some((file) => !known.has(path.resolve(file)))
      )
        return false;
      walks.set(state.digest, walked.directories);
      inputs.push({
        evidence: {
          ...input.evidence,
          state: {
            ...state,
            digest: projectMembershipDigest(state.policy, walked.directories),
            directories: walked.directories.map((directory) => directory.path),
          },
        },
        file: input.file,
      });
    }
    // First, because a change that the observation reports restates the record.
    recordWithout(record, files, walks);
    reobserve(record, project, inputs);
    return true;
  };

  /**
   * Observe `inputs` for a project whose report ended their conditions, without
   * a compile that read them.
   *
   * The observer may hold a report on another of them for the end of its event
   * wave, and a new registration drops that report. So no moment is named as
   * the one the inputs were read at, and each is compared with the disk now.
   */
  const reobserve = (
    record: string,
    project: BridgeProject,
    inputs: readonly TtscWatchInput[],
  ): void => {
    project.inputs = inputs;
    observer.replace(record, inputs);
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
  const holds = (record: string): boolean => {
    const project = projects.get(record);
    return project !== undefined && hasExistingPath(project.modules.keys());
  };
  BRIDGES.add(holds);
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
      for (const project of projects.values()) {
        cancel(project);
        project.retries.close();
      }
      projects.clear();
      BRIDGES.delete(holds);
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
            if (!depends(module.signal)) forget(project, key);
          if (!project.watched) project.owed.clear();
        } else if (completed)
          for (const [key, owedIn] of project.owed) {
            if (owedIn === pass) continue;
            project.owed.delete(key);
            // The host had to run it and did not, so it holds it no more. A
            // probe that was not asked yet was served from its cache.
            if (
              key !== EVERY &&
              (project.probe?.modules.includes(key) !== true ||
                project.probe.asked)
            )
              forget(project, key);
          }
        if (completed) handOn(record, project);
        // A build that failed is not repeated for what it already knew.
        let owedInPass = false;
        if (!completed) {
          for (const owedIn of project.owed.values()) {
            if (owedIn === pass) {
              owedInPass = true;
              break;
            }
          }
        }
        if (completed || owedInPass)
          schedule(record, project, FIRST_SIGNAL_DELAY_MS);
        else cancel(project);
      }
    },
    owes(record, module) {
      if (record === undefined) {
        for (const project of projects.values()) {
          if (project.owed.size !== 0) return true;
        }
        return false;
      }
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
        if (host.pooled === true)
          projectSignals.acknowledge(module.signal, delivery?.digest);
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
        } else if (project.probe?.modules.includes(key) !== true)
          settle(project, key);
        return answer();
      }

      const previous = project.good;
      const told = previous?.affected ?? GENERATIONS.get(record)?.affected;
      const first = GENERATIONS.get(record)?.inputs !== inputs;
      project.inputs = inputs;
      project.startedAt = startedAt;
      project.privateStorage = privateStorage;
      // What the restored modules were told already: these inputs, or all.
      const heard = project.owed.has(EVERY) ? undefined : project.changed;
      project.changed = NOTHING;
      settle(project, EVERY);
      settle(project, key);
      endProbe(project);
      if (project.owed.size === 0) cancel(project);
      if (!failed) {
        project.good = {
          affected: delivery?.affected ?? previous?.affected,
          inputs,
        };
        if (delivery?.affected !== undefined)
          BoundedMap.set(
            GENERATIONS,
            record,
            {
              affected: delivery.affected,
              inputs,
              owner,
            },
            MAX_SHARED_BRIDGE_GENERATIONS,
          );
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
        // Two matchers know every module a root file reaches that appeared or
        // vanished. The membership of a record was proven by the observer when
        // the bridge took it.
        const differing =
          previous === undefined
            ? undefined
            : differingWatchInputs(previous.inputs, inputs);
        const moved =
          differing?.membership === true &&
          previous?.affected !== undefined &&
          delivery.affected === undefined
            ? undefined
            : (differing?.files ?? NOTHING);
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
        const untold = moved && new Set(without(moved, heard));
        const reachesUntold = reaching(untold);
        // The change moved the signals its old graph reached, and no others.
        const known =
          moved && new Set([...moved].filter((input) => heard?.has(input)));
        const learned = (other: string): boolean =>
          known !== undefined &&
          known.size !== 0 &&
          delivery.affected !== undefined &&
          reachedBy(delivery.affected, other, known) &&
          (told === undefined || !reachedBy(told, other, known));
        const stale = select(
          record,
          project,
          reaching(moved),
          // Another compiler of this process that registered this generation
          // already moved the restored ones.
          first && heard !== undefined && moved?.size !== 0
            ? (other) => reachesUntold(other) || learned(other)
            : undefined,
          untold?.size !== 0,
        );
        // Another worker of the pool may have run some from this generation.
        const stands = (signal: string): boolean =>
          host.pooled === true &&
          delivery.digest !== undefined &&
          projectSignals.acknowledged(signal, delivery.digest);
        const modules = stale.modules.filter(
          (other) =>
            other !== key &&
            !project.owed.has(other) &&
            !stands(project.modules.get(other)!.signal),
        );
        const restored = stale.restored.filter((signal) => !stands(signal));
        if (modules.length + restored.length !== 0)
          owe(record, project, modules, [], restored);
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

  /** How long the timer that was started last waits, in milliseconds. */
  delay: number;

  /** Whether a change waits for a generation that reads it. */
  due: boolean;

  /** The last successful generation, or a record's inputs before the first. */
  good?: {
    affected: TtscProjectRegistration["affected"];
    inputs: readonly TtscWatchInput[];
  };

  /** What the observer was last given, and the pass token it was given with. */
  inputs?: readonly TtscWatchInput[] | undefined;
  startedAt?: number | undefined;

  modules: Map<string, BridgeModule>;

  /** Each run owed, a module's or {@link EVERY}, with the pass that owed it. */
  owed: Map<string, number>;

  privateStorage: boolean;

  /**
   * The owed modules that only carry the next compile. Whichever compiler or
   * worker first records the current state of what `changed` has answered them.
   * They are `asked` once their signals moved, and from then on no cache may
   * serve them.
   */
  probe?: { asked: boolean; modules: string[] } | undefined;

  /** Runs each retry, and goes on after one that failed. */
  retries: CallbackScope;

  /** Every known module signal, with the module it runs. */
  signals: Map<string, string | undefined>;

  timer?: { cancel(): void } | undefined;

  /** Whether the host's last compile depended on the project. */
  watched: boolean;
}

/** Maximum cross-bridge generation entries retained per process. */
const MAX_SHARED_BRIDGE_GENERATIONS = 128;

/**
 * The latest generation each project's modules were delivered from, shared by
 * the bridges of this process: the compilers of one Next session each open
 * one.
 */
const GENERATIONS = new Map<
  string,
  {
    affected: NonNullable<TtscProjectRegistration["affected"]>;
    inputs: readonly TtscWatchInput[];
    owner: object;
  }
>();

/** Whether each open bridge of this process has a module of a record to ask. */
const BRIDGES = new Set<(record: string) => boolean>();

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

/** How long the retry after one that waited `delay` waits. */
function following(delay: number): number {
  return Math.min(delay * 4, MAX_TIMER_DELAY_MS);
}

/** The files of a set that another one lacks. */
function without(
  files: ReadonlySet<string>,
  others: ReadonlySet<string> | undefined,
): string[] {
  return [...files].filter((file) => others?.has(file) !== true);
}

/** Whether any path in `paths` currently exists on disk. */
function hasExistingPath(paths: Iterable<string>): boolean {
  for (const location of paths) {
    if (fs.existsSync(location)) return true;
  }
  return false;
}

/** Whether any open bridge in this process holds a live module for `record`. */
function anyBridgeHolds(record: string): boolean {
  for (const holds of BRIDGES) {
    if (holds(record)) return true;
  }
  return false;
}

/** Whether every path in `files` matches its stored record evidence on disk. */
function everyRecordedInputMatchesDisk(
  files: ReadonlySet<string>,
  record: NonNullable<ReturnType<typeof readProjectRecordFile>>,
): boolean {
  for (const input of files) {
    const evidence = record.inputs[input];
    if (
      evidence === undefined ||
      !watchInputEvidenceMatchesDisk(input, evidence, undefined, record.root)
    )
      return false;
  }
  return true;
}

/**
 * The inputs a record states, if it holds the current state of `files`, or,
 * without them, of the project's membership. No record answers for unknown
 * files.
 */
function recordedInputs(
  file: string,
  files: ReadonlySet<string> | undefined,
): readonly TtscWatchInput[] | undefined {
  const record = files === undefined ? undefined : readProjectRecordFile(file);
  if (files === undefined || record === undefined) return undefined;
  const current =
    files.size === 0
      ? record.membership !== null &&
        projectMembershipMatches(record.root, {
          codec: "membership",
          ...record.membership,
        })
      : everyRecordedInputMatchesDisk(files, record);
  return current ? projectRecordWatchInputs(record) : undefined;
}

/**
 * Let a record state its project without the vanished `files` that reached no
 * module. The next session would otherwise find the project moved and run every
 * module once.
 *
 * @param walks The directories of the present walk, under the membership digest
 *   it replaces. A record with another digest belongs to another generation, or
 *   another compiler has restated it.
 */
function recordWithout(
  file: string,
  files: ReadonlySet<string>,
  walks: Map<string, ReturnType<typeof walkProjectInputs>["directories"]>,
): void {
  try {
    const record = readProjectRecordFile(file);
    const directories =
      record?.membership && walks.get(record.membership.digest);
    if (!record?.membership || !directories) return;
    writeProjectRecordFile(file, {
      ...record,
      inputs: Object.fromEntries(
        Object.entries(record.inputs).filter(
          ([input]) => !files.has(path.resolve(input)),
        ),
      ),
      membership: {
        digest: membershipRecordDigest(record.membership.policy, directories),
        directories: directories.map((directory) => directory.path),
        policy: record.membership.policy,
      },
    });
  } catch {
    // The next session then runs the modules, which is only slower.
  }
}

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
