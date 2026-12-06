import path from "node:path";

import type { ResidentCheckWatchChange } from "../../../compiler/internal/build/ResidentCheckWatchChange";
import { ResidentCheckWatchSession } from "../../../compiler/internal/build/ResidentCheckWatchSession";
import type { RunBuildOptions } from "../../../compiler/internal/build/RunBuildOptions";
import { runBuild } from "../../../compiler/internal/build/runBuild";
import { withWorkspaceInputFiles } from "../../../compiler/internal/build/withWorkspaceInputFiles";
import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import type { TtscPluginSourceInputsHandler } from "../../../structures/internal/TtscSingleFileEmitOptions";
import { PendingResidentCheckWatchChanges } from "../PendingResidentCheckWatchChanges";
import { createWorkspaceProjectChecks } from "../createWorkspaceProjectChecks";
import { AsyncWatchTopology } from "./AsyncWatchTopology";
import type { WatchInputChange } from "./WatchInputChange";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";

/**
 * Run a watch cycle's delegated workspace project checks as a one-shot check
 * runs them, and watch each delegated project so a change to it starts a
 * cycle.
 *
 * A cycle's hook checks each reached config with the same options a one-shot
 * check uses. A project keeps its last result until its own watch topology
 * reports a change, and the result replays the configs it delegated so the
 * cycle reaches the same projects. Projects no cycle reaches are closed.
 *
 * A project first reached in a cycle is checked before its watchers exist, so
 * an edit between that check's reads and the registration would go unseen.
 * After registering, the project is checked once more off the cycle; a
 * different result replaces the stored one and starts a cycle. The same check
 * follows a publication that changed what the project's watchers observe.
 *
 * Delegated checks run either synchronously through `checks()` as a one-shot
 * check or asynchronously through `checksAsync()`, where each delegated project
 * retains its own `ResidentCheckWatchSession` across edits. Each project's
 * watchers live on their own worker thread, so an event during a check is
 * delivered once it returns rather than lost.
 *
 * @evidence contracts/common.md#principled-implementation Delegated configs come from the checks' own reports and each is checked through its own project options (sync one-shot or per-project resident session), so watch and one-shot report the same projects with the same output; reuse rests on each project's own topology notifications.
 * @evidence contracts/common.md#clear-and-simple-design One owner holds per-project results, delegations, resident sessions and topologies; createWorkspaceProjectChecks keeps queueing, cycle claims and output assembly for both lanes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unregistered and republished projects are checked again after registration instead of being assumed unchanged; a project whose watch cannot register is checked on every cycle.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs state reuse, replay, closing and the registration window the second check closes.
 * @evidence contracts/portability.md#os-neutral-implementation Each project's watch is an AsyncWatchTopology, which owns native identity and backend policy; this owner handles config paths as the checks report them.
 * @evidence contracts/performance.md#efficient-algorithms A cycle runs a delegated check only for a new or changed project; an unchanged project costs one replay. A project's second check runs once per registration or changed publication.
 * @evidence contracts/performance.md#reuse-equivalent-work A stored result stands for a project until its own inputs change, which is the one-shot check's result for unchanged inputs.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Results, delegations, resident sessions and topologies are held per reached project and released once no cycle reaches it; close awaits every topology's and resident session's closure.
 */
export class WorkspaceProjectWatch {
  private readonly units = new Map<string, Unit>();
  private reached = new Set<string>();
  private closed = false;

  /**
   * Create an owner with no watched project; the first cycle's hook adds them.
   *
   * @param options The base options every delegated check and watch receives.
   * @param callbacks Change requests, errors and terminal topology failures.
   * @param operations The delegated checks, resident session factory and
   *   topology factory; the defaults run real one-shot checks,
   *   `ResidentCheckWatchSession` instances and worker topologies.
   */
  public constructor(
    private readonly options: Pick<
      RunBuildOptions,
      "cacheDir" | "checkers" | "singleThreaded"
    >,
    private readonly callbacks: WorkspaceProjectWatch.Callbacks,
    private readonly operations: WorkspaceProjectWatch.Operations = {
      check: runBuild,
      checkAsync: runBuild.async,
      createSession: () => new ResidentCheckWatchSession(),
      createTopology: (options, callbacks) =>
        new AsyncWatchTopology(options, callbacks),
    },
  ) {}

  /**
   * The delegated-check hook for one watch cycle.
   *
   * @returns A hook that checks a new or changed project and replays the stored
   *   result and delegations of an unchanged one.
   * @evidence contracts/common.md#principled-implementation The shared queue claims each reached config once per cycle, and this owner decides only whether a project's stored result still stands.
   * @evidence contracts/common.md#clear-and-simple-design createWorkspaceProjectChecks owns queueing and output assembly for both lanes; this hook supplies only the per-project check.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A project without a stored result, or marked by its watch, is checked instead of replayed.
   * @evidence contracts/common.md#meaningful-documentation The return description states when a project is checked and when it is replayed.
   * @evidence contracts/portability.md#os-neutral-implementation Configs are the native paths the checks report; the queue resolves the consumer natively.
   * @evidence contracts/performance.md#efficient-algorithms A replay costs one map lookup and one enqueue; only new or changed projects run a check.
   * @evidence contracts/performance.md#reuse-equivalent-work An unchanged project's stored result and delegations stand in for its check.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The hook retains the cycle's claimed configs until the cycle ends; units are released by settle.
   */
  public checks(): NonNullable<RunBuildOptions["checkWorkspaceProjects"]> {
    return createWorkspaceProjectChecks(this.options, (config, enqueue) =>
      this.check(config, enqueue),
    );
  }

  /**
   * Asynchronous delegated-check hook for one watch cycle. Each reached
   * workspace project keeps its own resident watch session across edits so
   * source edits update its Program incrementally instead of cold-starting a
   * one-shot check subprocess.
   *
   * @returns An async hook that checks a new or changed project through its
   *   resident session and replays unchanged projects.
   * @evidence contracts/common.md#principled-implementation Shares the cycle-claiming queue with `checks` while running each dirty project through its own resident session with the coalesced watch changes it observed.
   * @evidence contracts/common.md#clear-and-simple-design Reuses `createWorkspaceProjectChecks.async`, `ResidentCheckWatchSession` and `PendingResidentCheckWatchChanges` instead of duplicating residency logic.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unregistered or dirty projects always run their real check; resident sessions close when a project leaves delegation or the watch closes.
   * @evidence contracts/common.md#meaningful-documentation Native prose states resident per-project sessions and unchanged replay.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths and process lifecycles remain owned by `ResidentCheckWatchSession` and `AsyncWatchTopology`.
   * @evidence contracts/performance.md#efficient-algorithms Unchanged projects replay in O(1); dirty projects apply incremental `UpdateProgram` updates in their resident check session and feed `programFiles` to topology refresh.
   * @evidence contracts/performance.md#reuse-equivalent-work Retains one resident session and cached result per reached delegated project until its own inputs move or it leaves the delegation graph.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Evicted units close both their topology and resident session; `close()` awaits all topologies and sessions.
   */
  public checksAsync(): NonNullable<
    RunBuildOptions["checkWorkspaceProjectsAsync"]
  > {
    return createWorkspaceProjectChecks.async(
      (config, enqueue) => this.checkAsync(config, enqueue),
      () => this.closed,
    );
  }

  /**
   * Register, publish and verify the projects this cycle reached, and close the
   * rest. Call after each cycle, before the next one starts.
   *
   * A cycle that threw says nothing about which projects the consumer still
   * delegates, so its unreached projects stay watched for the next cycle.
   *
   * @param complete False when the cycle threw before reporting its result.
   * @evidence contracts/common.md#principled-implementation Closing follows the delegations a completed cycle reported; registration precedes the second check so no edit falls between them.
   * @evidence contracts/common.md#clear-and-simple-design One step per cycle closes, registers, publishes and verifies, in that order, after the consumer's own reconciliation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused registration leaves the project marked for a fresh check instead of trusting its stored result, and an interrupted cycle closes nothing it cannot account for.
   * @evidence contracts/common.md#meaningful-documentation The paragraphs state the calling order and why a thrown cycle keeps its projects.
   * @evidence contracts/portability.md#os-neutral-implementation Each topology owns native registration; this step passes the reported config and its directory.
   * @evidence contracts/performance.md#efficient-algorithms Work is proportional to the watched projects; only new or republished projects run a second check.
   * @evidence contracts/performance.md#reuse-equivalent-work Unchanged publications are skipped by key, and an existing topology refreshes instead of being recreated.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Unreached projects of a completed cycle close and release their topology, resident session and result here.
   */
  public async settle(complete = true): Promise<void> {
    if (this.closed) return;
    const reached = this.reached;
    this.reached = new Set();
    for (const [config, unit] of [...this.units]) {
      if (this.closed) return;
      if (complete && !reached.has(config)) {
        this.units.delete(config);
        await unit.topology
          ?.close()
          .catch((error: unknown) => this.callbacks.onError(config, error));
        await unit.session
          ?.close()
          .catch((error: unknown) => this.callbacks.onError(config, error));
      }
    }
    for (const config of reached) {
      if (this.closed) return;
      const unit = this.units.get(config);
      const captured = unit?.captured;
      if (unit === undefined || captured === undefined) continue;
      unit.captured = undefined;
      try {
        const fresh = unit.topology === undefined;
        if (unit.topology === undefined) {
          unit.topology = this.operations.createTopology(
            {
              cacheDir: this.options.cacheDir,
              cwd: path.dirname(config),
              emit: false,
              files: [],
              tsconfig: config,
            },
            this.topologyCallbacks(unit),
          );
          await unit.topology.refresh(false);
          if (this.closed) return;
        }
        const republished = await this.publish(unit, captured);
        if (this.closed) return;
        // A membership change since the check already marked the project; the
        // worker applies the report only at the revision the check saw.
        if (!fresh && unit.topology.membershipRevision === unit.revision) {
          await unit.topology.refresh(true, unit.programFiles, unit.revision);
          if (this.closed) return;
        }
        if (fresh || republished) {
          await this.verify(config, unit);
          if (this.closed) return;
        }
      } catch (error) {
        if (this.closed) return;
        // Without a registered watch, only a fresh reload can stand for it:
        // edits (including config edits) may have landed while unwatched, so
        // an empty resident delta must not reuse a stale Program.
        unit.dirty = true;
        unit.pending.push(undefined, true);
        this.callbacks.onError(config, error);
      }
    }
  }

  /**
   * Wait until every project topology has delivered its notifications.
   *
   * @evidence contracts/common.md#principled-implementation Idleness is each topology's own delivery barrier, so a settled watch has no undelivered project change.
   * @evidence contracts/common.md#clear-and-simple-design One join over the watched projects' barriers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No timer stands in for a topology's barrier.
   * @evidence contracts/common.md#meaningful-documentation The summary states what completion means.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The topologies own native delivery.
   * @evidence contracts/performance.md#efficient-algorithms One barrier per watched project, awaited together.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each wait must observe the current deliveries.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The wait holds only the joined promises until they settle.
   */
  public async whenIdle(): Promise<void> {
    await Promise.all(
      [...this.units.values()].map((unit) => unit.topology?.whenIdle()),
    );
  }

  /**
   * Close every project topology and resident session, rejecting with any
   * closing failure.
   *
   * @evidence contracts/common.md#principled-implementation Every topology and resident session closes even when another fails, and each failure is reported.
   * @evidence contracts/common.md#clear-and-simple-design One settled join closes all projects and aggregates the failures.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed closure is rethrown instead of ignored, and later settles or checks register nothing.
   * @evidence contracts/common.md#meaningful-documentation The summary states that both topologies and resident sessions close and that failures reject.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The topologies and resident sessions own native release.
   * @evidence contracts/performance.md#efficient-algorithms One topology close and one resident-session close per watched project, run together.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Closing happens once per watch.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every unit is released and every topology's worker and resident session is closed.
   */
  public async close(): Promise<void> {
    this.closed = true;
    const units = [...this.units.values()];
    this.units.clear();
    this.reached.clear();
    const results = await Promise.allSettled(
      units.flatMap((unit) => [unit.topology?.close(), unit.session?.close()]),
    );
    const errors = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length !== 0)
      throw new AggregateError(
        errors,
        "ttsc: workspace project watch shutdown failed",
      );
  }

  private check(
    config: string,
    enqueue: NonNullable<RunBuildOptions["checkWorkspaceProjects"]>,
  ): TtscBuildResult {
    if (this.closed) throw new Error("ttsc: workspace project watch closed");
    this.reached.add(config);
    let unit = this.units.get(config);
    if (unit === undefined) {
      unit = {
        delegated: [],
        dirty: true,
        pending: new PendingResidentCheckWatchChanges(),
      };
      this.units.set(config, unit);
    }
    if (!unit.dirty && unit.result !== undefined) {
      if (unit.delegated.length !== 0)
        enqueue(config, unit.delegated, unit.owner);
      return unit.result;
    }
    // A notification for an edit made during this check marks it again.
    unit.dirty = false;
    unit.pending.take();
    unit.revision = unit.topology?.membershipRevision;
    const observed = this.observe(config);
    let result: TtscBuildResult;
    try {
      result = this.operations.check(observed.options);
    } catch (error) {
      unit.dirty = true;
      unit.pending.push(undefined, true);
      throw error;
    }
    // A sync check bypassed any existing resident session and drained its
    // pending deltas, so force a reload if a later async cycle resumes it.
    if (unit.session !== undefined) unit.pending.push(undefined, true);
    Object.assign(unit, observed.record(), {
      programFiles: result.programFiles,
      result,
    });
    if (unit.delegated.length !== 0)
      enqueue(config, unit.delegated, unit.owner);
    return result;
  }

  private async checkAsync(
    config: string,
    enqueue: NonNullable<RunBuildOptions["checkWorkspaceProjects"]>,
  ): Promise<TtscBuildResult> {
    if (this.closed) throw new Error("ttsc: workspace project watch closed");
    this.reached.add(config);
    let unit = this.units.get(config);
    if (unit === undefined) {
      unit = {
        delegated: [],
        dirty: true,
        pending: new PendingResidentCheckWatchChanges(),
      };
      this.units.set(config, unit);
    }
    if (!unit.dirty && unit.result !== undefined) {
      if (unit.delegated.length !== 0)
        enqueue(config, unit.delegated, unit.owner);
      return unit.result;
    }
    unit.dirty = false;
    const change = unit.pending.take();
    unit.revision = unit.topology?.membershipRevision;
    const observed = this.observe(config);
    let result: TtscBuildResult;
    try {
      result = await this.runUnitCheck(unit, observed.options, change);
    } catch (error) {
      if (!this.closed) {
        unit.dirty = true;
        unit.pending.push(undefined, true);
      }
      throw error;
    }
    if (this.closed) throw new Error("ttsc: workspace project watch closed");
    Object.assign(unit, observed.record(), {
      programFiles: result.programFiles,
      result,
    });
    if (unit.delegated.length !== 0)
      enqueue(config, unit.delegated, unit.owner);
    return result;
  }

  private runUnitCheck(
    unit: Unit,
    options: RunBuildOptions,
    change: ResidentCheckWatchChange,
  ): Promise<TtscBuildResult> {
    if (this.closed) throw new Error("ttsc: workspace project watch closed");
    if (this.operations.createSession !== undefined) {
      unit.session ??= this.operations.createSession();
      return unit.session.run(options, change);
    }
    return this.operations.checkAsync(options);
  }

  /** Check a newly watched or republished project again, off the cycle. */
  private async verify(config: string, unit: Unit): Promise<void> {
    if (this.closed || unit.dirty) return;
    const revision = unit.topology?.membershipRevision;
    const observed = this.observe(config);
    // An edit that landed before watchers registered produced no path delta
    // and may have touched tsconfig, plugin config or plugin contributors, so
    // reload the resident session to re-resolve and re-read from disk.
    const result = await this.runUnitCheck(unit, observed.options, {
      reload: true,
    });
    if (this.closed || this.units.get(config) !== unit || unit.dirty) return;
    const record = observed.record();
    if (record.captured !== undefined) {
      await this.publish(unit, record.captured);
      if (this.closed || this.units.get(config) !== unit || unit.dirty) return;
    }
    const programFilesChanged =
      result.programFiles !== undefined &&
      !sameStringList(result.programFiles, unit.programFiles);
    const resultChanged =
      unit.result === undefined ||
      result.status !== unit.result.status ||
      result.stdout !== unit.result.stdout ||
      result.stderr !== unit.result.stderr ||
      record.delegated.join("\n") !== unit.delegated.join("\n");
    if (resultChanged) {
      Object.assign(unit, record, {
        captured: undefined,
        programFiles: result.programFiles,
        result,
      });
    } else if (programFilesChanged) {
      unit.programFiles = result.programFiles;
    }
    if (
      programFilesChanged &&
      unit.topology !== undefined &&
      unit.topology.membershipRevision === revision
    ) {
      await unit.topology.refresh(true, result.programFiles, revision);
      if (this.closed) return;
    }
    if (resultChanged) this.callbacks.onChange();
  }

  /** One delegated check's options, recording what it reports. */
  private observe(config: string): {
    options: RunBuildOptions;
    record(): Pick<Unit, "captured" | "delegated" | "owner">;
  } {
    let delegated: readonly string[] = [];
    let owner: string | undefined;
    const captured: Captured = {};
    return {
      options: {
        cacheDir: this.options.cacheDir,
        checkers: this.options.checkers,
        checkWorkspaceProjects: (_, configs, ownerConfig) => {
          delegated = configs;
          owner = ownerConfig;
          return { diagnostics: [], status: 0, stderr: "", stdout: "" };
        },
        cwd: path.dirname(config),
        emit: false,
        onProjectInputs: (snapshot) => {
          captured.projectInputs = snapshot;
        },
        onWatchInputs: ((...inputs) => {
          captured.watchInputs = inputs;
        }) as TtscPluginSourceInputsHandler,
        onWorkspaceInputs: (inputs) => {
          captured.workspaceInputs = inputs;
        },
        quiet: true,
        singleThreaded: this.options.singleThreaded,
        tsconfig: config,
      },
      record: () => ({ captured, delegated, owner }),
    };
  }

  /** Publish a check's inputs to its project's watch; tell whether they moved. */
  private async publish(unit: Unit, captured: Captured): Promise<boolean> {
    const topology = unit.topology;
    if (topology === undefined) return false;
    let moved = false;
    const files = Object.keys(captured.workspaceInputs ?? {}).sort();
    // A prepared check always reports its project's inputs, possibly none; a
    // check that failed before preparation keeps the last ones watched.
    const snapshot = captured.projectInputs ?? unit.published?.projectInputs;
    if (snapshot !== undefined) {
      const merged = withWorkspaceInputFiles(snapshot, files);
      const key = JSON.stringify(merged);
      if (key !== unit.published?.projectInputsKey) {
        await topology.setProjectInputs(merged);
        if (this.closed) return false;
        unit.published = {
          ...unit.published,
          projectInputs: snapshot,
          projectInputsKey: key,
        };
        moved = true;
      }
    }
    if (captured.watchInputs !== undefined) {
      const key = JSON.stringify(captured.watchInputs[0]);
      if (key !== unit.published?.watchInputsKey) {
        await topology.setExtraInputs(...captured.watchInputs);
        if (this.closed) return false;
        unit.published = { ...unit.published, watchInputsKey: key };
        moved = true;
      }
    }
    return moved;
  }

  private topologyCallbacks(unit: Unit): WatchTopologyWorkerProtocol.Callbacks {
    const changed = (change?: WatchInputChange, reload = false): void => {
      if (this.closed) return;
      unit.pending.push(change, reload);
      unit.dirty = true;
      this.callbacks.onChange();
    };
    return {
      onError: (location, error) => this.callbacks.onError(location, error),
      onFailure: (error) => this.callbacks.onFailure(error),
      onInputChange: (change) => changed(change, false),
      onTopologyChange: () => changed(undefined, true),
    };
  }
}

export namespace WorkspaceProjectWatch {
  /**
   * What the watch reports to the launcher's cycle owner.
   *
   * @evidence contracts/common.md#principled-implementation Change, recoverable error and terminal failure keep the meanings the consumer's own topology callbacks have.
   * @evidence contracts/common.md#clear-and-simple-design Three callbacks map onto the launcher's existing trigger, error report and session retirement.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A lost project watch is reported as terminal instead of being treated as quiet.
   * @evidence contracts/common.md#meaningful-documentation Each member states when it is called.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The signatures perform no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The signatures choose no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signatures grant no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signatures acquire no resource.
   */
  export interface Callbacks {
    /**
     * A delegated project changed; run another cycle.
     *
     * @evidence contracts/common.md#principled-implementation Called for a project watch's notification or a differing second check.
     * @evidence contracts/common.md#clear-and-simple-design The launcher's trigger already coalesces requests into one cycle.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Every observed change is forwarded; none is dropped as redundant here.
     * @evidence contracts/common.md#meaningful-documentation The summary states the requested action.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The signature performs no native operation.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature grants no reuse.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource.
     */
    onChange(): void;
    /**
     * A delegated project's watch reported or met an error.
     *
     * @param location The config or path the error concerns.
     * @param error The failure.
     * @evidence contracts/common.md#principled-implementation Recoverable topology errors and refused registrations are reported with their location.
     * @evidence contracts/common.md#clear-and-simple-design The launcher prints them as it prints its own topology's errors.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The original failure is passed through unchanged.
     * @evidence contracts/common.md#meaningful-documentation The parameters state what each argument names.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The signature performs no native operation.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature grants no reuse.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource.
     */
    onError(location: string, error: unknown): void;
    /**
     * A delegated project's watch thread failed for good.
     *
     * @param error The terminal failure.
     * @evidence contracts/common.md#principled-implementation A dead watch thread can no longer stand for its project, so the session must retire as it does for its own topology.
     * @evidence contracts/common.md#clear-and-simple-design The launcher finishes the watch through the same path as its own terminal failure.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The session does not keep running with an unwatched project.
     * @evidence contracts/common.md#meaningful-documentation The summary states that the failure is terminal.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The signature performs no native operation.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature grants no reuse.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource.
     */
    onFailure(error: unknown): void;
  }

  /**
   * The delegated checks, resident session factory and topology factory.
   *
   * @evidence contracts/common.md#principled-implementation The defaults are the real one-shot build lanes, resident watch sessions and the worker topology the consumer watch uses.
   * @evidence contracts/common.md#clear-and-simple-design Four operations (`check`, `checkAsync`, `createSession` and `createTopology`) are the owner's only effects, so a unit can supply them through the constructor.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Supplying them replaces no global, filesystem function or environment.
   * @evidence contracts/common.md#meaningful-documentation Each member states its role.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The signatures perform no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The signatures choose no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signatures grant no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signatures acquire no resource.
   */
  export interface Operations {
    /**
     * Check one delegated project inside the cycle.
     *
     * @param options The one-shot check options for the project.
     * @returns The project's check result.
     * @evidence contracts/common.md#principled-implementation The default is the synchronous one-shot build the cycle hook requires.
     * @evidence contracts/common.md#clear-and-simple-design The caller supplies every option; the operation only runs it.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure surfaces as a thrown error or a nonzero status.
     * @evidence contracts/common.md#meaningful-documentation The summary states where it runs.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The build lane owns native spawning.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The owner decides reuse before calling it.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The build lane owns its processes.
     */
    check(options: RunBuildOptions): TtscBuildResult;
    /**
     * Check one newly registered project again, off the cycle.
     *
     * @param options The one-shot check options for the project.
     * @returns The project's check result.
     * @evidence contracts/common.md#principled-implementation The default is the asynchronous one-shot build, so the second check does not block the event loop.
     * @evidence contracts/common.md#clear-and-simple-design The caller supplies every option; the operation only runs it.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure rejects, and the caller reports it as the project's error.
     * @evidence contracts/common.md#meaningful-documentation The summary states when it runs.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The build lane owns native spawning.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The owner decides when a second check is needed.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The build lane owns its processes.
     */
    checkAsync(options: RunBuildOptions): Promise<TtscBuildResult>;
    /**
     * Optional resident session factory per delegated project. When supplied
     * (the default in production watch), `checksAsync` and `verify` run through
     * one long-lived session per delegated project instead of cold one-shot
     * builds.
     *
     * @evidence contracts/common.md#principled-implementation Uses the same `ResidentCheckWatchSession` owner as the consumer watch.
     * @evidence contracts/common.md#clear-and-simple-design Optional factory preserves unit tests that supply only `check`/`checkAsync`.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Real resident sessions own check sidecars and incremental state.
     * @evidence contracts/common.md#meaningful-documentation Native prose states production default and optionality.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The session owns native spawning.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work One session is retained per delegated project.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources `settle` and `close` close created sessions.
     */
    createSession?(): Pick<ResidentCheckWatchSession, "close" | "run">;
    /**
     * Create one delegated project's watch.
     *
     * @param options The project's topology options.
     * @param callbacks The project's notifications.
     * @returns The project's watch.
     * @evidence contracts/common.md#principled-implementation The default is the worker topology the consumer watch uses, with the project's own config and directory.
     * @evidence contracts/common.md#clear-and-simple-design The owner uses only the topology members it names.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Notifications reach the owner unchanged.
     * @evidence contracts/common.md#meaningful-documentation The summary states what is created.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The topology owns native watching.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The owner keeps one topology per watched project.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The owner closes what it creates.
     */
    createTopology(
      options: WatchTopologyWorkerProtocol.Options,
      callbacks: WatchTopologyWorkerProtocol.Callbacks,
    ): Pick<
      AsyncWatchTopology,
      | "close"
      | "membershipRevision"
      | "refresh"
      | "setExtraInputs"
      | "setProjectInputs"
      | "whenIdle"
    >;
  }
}

function sameStringList(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

/** Inputs one delegated check reported, awaiting publication. */
interface Captured {
  projectInputs?: ITtscProjectInputSnapshot;
  watchInputs?: Parameters<AsyncWatchTopology["setExtraInputs"]>;
  workspaceInputs?: Readonly<Record<string, string>>;
}

/** One delegated project's stored check and watch. */
interface Unit {
  captured?: Captured;
  delegated: readonly string[];
  dirty: boolean;
  owner?: string;
  pending: PendingResidentCheckWatchChanges;
  programFiles?: readonly string[];
  published?: {
    projectInputs?: ITtscProjectInputSnapshot;
    projectInputsKey?: string;
    watchInputsKey?: string;
  };
  result?: TtscBuildResult;
  revision?: number;
  session?: Pick<ResidentCheckWatchSession, "close" | "run">;
  topology?: ReturnType<WorkspaceProjectWatch.Operations["createTopology"]>;
}
