import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { ResidentCheckProcessPool } from "../../../compiler/internal/ResidentCheckProcessPool";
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
import { SharedWatchTopologyThread } from "./SharedWatchTopologyThread";
import type { WatchInputChange } from "./WatchInputChange";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";

/**
 * Run a watch cycle's delegated workspace project checks as a one-shot check
 * runs them, and watch each delegated project so a change to it starts a
 * cycle.
 *
 * A cycle's hook checks each reached config with the same options a one-shot
 * check uses. A project keeps its last result and delegations while its config
 * has the same lookup result and its watch covers unchanged inputs. A changed
 * target, removal or recovery retires the project even before its watch reports
 * the change (#3381, #3416). A project dropped by a completed cycle stops
 * delivering callbacks before any departing topology closes (#3222).
 *
 * After an error of its watch, an edit of the project may go unreported. Every
 * later asynchronous cycle therefore has the watch compare every input first
 * (#3905). Where the comparison is incomplete, and in every synchronous cycle,
 * the project is checked again and loads its Program anew, until the first
 * check after all its watches stand again (#3642). Loss of a plugin watch then
 * also requires selecting the execution again (#3218).
 *
 * Delegated checks run either synchronously through `checks()` as a one-shot
 * check or asynchronously through `checksAsync()`, where each delegated project
 * retains its own `ResidentCheckWatchSession` across edits. Each project's
 * watchers use a shared worker thread that can deliver events during a check.
 *
 * An asynchronous cycle registers a newly reached project's watch before the
 * project's resident check, as the consumer's own watch does. Every resident
 * check of a listed project publishes its plugin and project inputs through the
 * watch before reading them, and stale workspace-ownership inputs mark the
 * project and start a cycle. The watch then takes the check's Program files
 * instead of listing the project again, and no second check follows
 * (samchon/ttsc#2012).
 *
 * Any other project first reached in a cycle is checked before its watchers
 * exist, so an edit between that check's reads and the registration would go
 * unseen. After registering, the project is checked once more off the cycle; a
 * different result replaces the stored one and starts a cycle. The same check
 * follows a publication that changed what the project's watchers observe.
 *
 * @evidence contracts/common.md#principled-implementation Delegated configs come from the checks' own reports and each is checked through its own project options (sync one-shot or per-project resident session), so watch and one-shot report the same projects with the same output; reuse rests on each project's own topology notifications. A watch registered before a check observes every read the check makes, which is the consumer watch's own ordering.
 * @evidence contracts/common.md#clear-and-simple-design One owner holds per-project results, delegations, resident sessions and topologies; createWorkspaceProjectChecks keeps queueing, cycle claims and output assembly for both lanes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A project registered only after its check, or republished, is checked again instead of being assumed unchanged; a project whose watch cannot register is checked on every cycle, and so is one whose watch reported an error unless a comparison reached every input.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs state reuse, replay, closing, the registration order of resident checks and the registration window the second check closes for the others.
 * @evidence contracts/portability.md#os-neutral-implementation Each project's watch is an AsyncWatchTopology, which owns native identity and backend policy; this owner handles config paths as the checks report them.
 * @evidence contracts/performance.md#efficient-algorithms A cycle runs a delegated check only for a new or changed project; an unchanged project costs one replay. A new project in an asynchronous cycle costs one resident check, whose report answers its root project's first membership, while a project it references lists once at registration, and again only when the registered directories hold an entry its listing never read (#2016); elsewhere a project's second check runs once per registration or changed publication.
 * @evidence contracts/performance.md#reuse-equivalent-work The reported spelling selects the check options. The queue's physical config and its availability must match before the watch can reuse a result, delegations or the session. A resident check's reported Program files stand in for the topology's post-check listing.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each reached project owns one result, session and topology. Replaced owners leave before the next resident check or at settlement after a synchronous check. Shutdown joins both attached and retiring owners.
 */
export class WorkspaceProjectWatch {
  private readonly units = new Map<string, Unit>();
  private readonly retired: Unit[] = [];
  private reached = new Set<string>();
  private closed = false;
  private closing: Promise<void> | undefined;
  private readonly evictions = new Set<Promise<void>>();

  /**
   * Create an owner with no watched project; the first cycle's hook adds them.
   *
   * @param options The base options every delegated check and watch receives,
   *   and the process pool the watch's resident sessions share.
   * @param callbacks Change requests, errors and terminal topology failures.
   * @param operations The delegated checks, resident session factory and
   *   topology factory; the defaults run real one-shot checks,
   *   `ResidentCheckWatchSession` instances over the shared pool and worker
   *   topologies.
   */
  public constructor(
    private readonly options: Pick<
      RunBuildOptions,
      "cacheDir" | "checkers" | "singleThreaded"
    > & { residentCheckProcesses?: ResidentCheckProcessPool },
    private readonly callbacks: WorkspaceProjectWatch.Callbacks,
    private readonly operations: WorkspaceProjectWatch.Operations = {
      check: runBuild,
      checkAsync: runBuild.async,
      createSession: () =>
        new ResidentCheckWatchSession(options.residentCheckProcesses),
      createTopology: createSharedTopologies(),
    },
  ) {}

  /**
   * The delegated-check hook for one watch cycle.
   *
   * @returns A hook that checks a new or changed project and replays the stored
   *   result and delegations of an unchanged one.
   * @evidence contracts/common.md#principled-implementation The shared queue claims each reached config once per cycle, and this owner decides only whether a project's stored result still stands.
   * @evidence contracts/common.md#clear-and-simple-design createWorkspaceProjectChecks owns queueing and output assembly for both lanes; this hook supplies only the per-project check.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A project without a stored result, marked by its watch, or whose watch may have missed a change, is checked instead of replayed.
   * @evidence contracts/common.md#meaningful-documentation The return description states when a project is checked and when it is replayed.
   * @evidence contracts/portability.md#os-neutral-implementation Configs are the native paths the checks report; the queue resolves the consumer natively.
   * @evidence contracts/performance.md#efficient-algorithms A replay costs one map lookup and one enqueue; only new or changed projects run a check.
   * @evidence contracts/performance.md#reuse-equivalent-work An unchanged project's stored result and delegations stand in for its check.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The hook retains the cycle's claimed configs until the cycle ends; units are released by settle.
   */
  public checks(): NonNullable<RunBuildOptions["checkWorkspaceProjects"]> {
    return createWorkspaceProjectChecks(this.options, this.check.bind(this));
  }

  /**
   * Asynchronous delegated-check hook for one watch cycle. Each reached
   * workspace project keeps its own resident watch session across edits so
   * source edits update its Program incrementally instead of cold-starting a
   * one-shot check subprocess.
   *
   * With a resident session, a project without a watch registers one before its
   * check, and every check of a listed project publishes its inputs through it;
   * `settle` then hands the watch the check's Program files and neither
   * publishes nor checks the project again. A refused registration is reported,
   * and the project reloads next cycle. The first failed creation requests
   * another cycle even if the check throws. Later attempts wait for a change
   * elsewhere (#3313, #3348).
   *
   * @returns An async hook that checks a new or changed project through its
   *   resident session and replays unchanged projects.
   * @evidence contracts/common.md#principled-implementation Shares the cycle-claiming queue with `checks` while running each dirty project through its own resident session with the coalesced watch changes it observed. A new project's watch registers before the session reads its inputs and receives each publication before the read it covers, as the consumer's `runWatch` orders its own topology and build.
   * @evidence contracts/common.md#clear-and-simple-design Reuses `createWorkspaceProjectChecks.async`, `ResidentCheckWatchSession` and `PendingResidentCheckWatchChanges` instead of duplicating residency logic; the session already proves workspace-ownership inputs through `onStaleWatchInputs`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Each project gets one automatic retry after failed creation and a separate recovery cycle after a failed first refresh. Both survive a thrown check, which still reports failed membership to an attached watch. Shutdown suppresses new requests.
   * @evidence contracts/common.md#meaningful-documentation Native prose states resident per-project sessions, registration before a new project's check, refusal handling and unchanged replay.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths and process lifecycles remain owned by `ResidentCheckWatchSession` and `AsyncWatchTopology`.
   * @evidence contracts/performance.md#efficient-algorithms Reuse costs one map lookup, a comparison of the physical paths and replay of the delegated configs and output. A replacement releases its old lease before the new session requests one. A new project costs one resident check whose report answers its first membership. A referenced project lists at registration and again only when the registered directories hold an entry its listing never read.
   * @evidence contracts/performance.md#reuse-equivalent-work Retains one resident session and cached result per reached delegated project until its own inputs move or it leaves the delegation graph. The first check's `programFiles` replace the post-check listing only while the topology's membership revision still equals the one the check saw.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Evicted units close both their topology and resident session; `close()` awaits all topologies and sessions, including a topology registered before a check that `close()` interrupted.
   */
  public checksAsync(): NonNullable<
    RunBuildOptions["checkWorkspaceProjectsAsync"]
  > {
    return createWorkspaceProjectChecks.async(
      this.checkAsync.bind(this),
      () => this.closed,
    );
  }

  /**
   * Register, publish and verify the projects this cycle reached, and close the
   * rest. Call after each cycle, before the next one starts.
   *
   * A project whose asynchronous check published through its registered watch
   * has nothing left to publish or verify: its watch takes the check's Program
   * files at the membership revision the check saw, after the cycle's output.
   *
   * A cycle that threw says nothing about which projects the consumer still
   * delegates, so its unreached projects stay watched for the next cycle. A
   * replaced config already has a new owner even in that case.
   *
   * @param complete False when the cycle threw before reporting its result.
   * @evidence contracts/common.md#principled-implementation Closing follows the delegations a completed cycle reported; registration precedes the second check so no edit falls between them. A project that registered before its check left no captured inputs and no window to verify.
   * @evidence contracts/common.md#clear-and-simple-design One step per cycle closes, registers, publishes and verifies, in that order, after the consumer's own reconciliation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused registration leaves the project marked for a fresh check instead of trusting its stored result, and an interrupted cycle closes nothing it cannot account for.
   * @evidence contracts/common.md#meaningful-documentation The paragraphs state the calling order, which projects it skips and why a thrown cycle keeps its projects.
   * @evidence contracts/portability.md#os-neutral-implementation Each topology owns native registration; this step passes the reported config and its directory.
   * @evidence contracts/performance.md#efficient-algorithms Work is proportional to the watched projects; only projects checked before their registration, or republished, run a second check.
   * @evidence contracts/performance.md#reuse-equivalent-work Unchanged publications are skipped by key, and an existing topology refreshes instead of being recreated.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Unreached projects of a completed cycle close and release their topology, resident session and result here.
   */
  public async settle(complete = true): Promise<void> {
    if (this.closed) return;
    const reached = this.reached;
    this.reached = new Set();
    if (complete) {
      // Retire every owner before the first close can deliver late events
      // for another departing project. Shutdown must join every lease (#3126).
      for (const [config, unit] of this.units) {
        if (reached.has(config)) continue;
        this.units.delete(config);
        this.retired.push(unit);
      }
    }
    if (this.retired.length !== 0) await this.releaseRetired();
    for (const config of reached) {
      if (this.closed) return;
      const unit = this.units.get(config);
      const membership = unit?.membership;
      if (unit !== undefined && membership !== undefined) {
        unit.membership = undefined;
        // The check's own Program stands in for a second listing (#1865); the
        // worker applies it only at the revision the check saw, and a
        // membership change since then already marked the project.
        const topology = unit.topology;
        // A listing in place of a report reads the current state, so only a
        // report needs the revision the check saw.
        if (
          topology !== undefined &&
          (!membership.programFiles?.length ||
            topology.membershipRevision === membership.revision)
        )
          try {
            await topology.refresh(
              true,
              membership.programFiles,
              membership.revision,
              membership.failed === true ? "reportFailed" : undefined,
            );
            if (membership.failed !== true && !this.closed)
              await topology.followUnresolvedImports(
                unit.result?.diagnostics ?? [],
              );
          } catch (error) {
            if (this.closed) return;
            unit.dirty = true;
            unit.pending.lose();
            unit.pending.push(undefined, true);
            this.callbacks.onError(config, error);
          }
        if (this.closed) return;
      }
      const captured = unit?.captured;
      if (unit === undefined || captured === undefined) continue;
      unit.captured = undefined;
      try {
        const fresh = unit.topology === undefined;
        const topology = unit.topology ?? this.createTopology(config, unit);
        if (fresh) {
          await topology.refresh(false);
          if (this.closed) return;
          unit.listed = true;
        }
        const republished = await this.publish(unit, captured);
        if (this.closed) return;
        // A membership change since the check already marked the project; the
        // worker applies the report only at the revision the check saw.
        if (
          !fresh &&
          (unit.programFiles?.length === 0 ||
            topology.membershipRevision === unit.revision)
        ) {
          await topology.refresh(true, unit.programFiles, unit.revision);
          if (this.closed) return;
          // A watch whose registration was refused now lists, so the next
          // resident check publishes through it again (#2012).
          if (this.operations.createSession !== undefined) unit.listed = true;
        }
        if (fresh || republished) {
          await this.verify(config, unit);
          if (this.closed) return;
        }
        // The check that settled the project tells which imports it left.
        await topology.followUnresolvedImports(unit.result?.diagnostics ?? []);
        if (this.closed) return;
      } catch (error) {
        if (this.closed) return;
        // Without a registered watch, only a fresh reload can stand for it:
        // edits (including config edits) may have landed while unwatched, so
        // an empty resident delta must not reuse a stale Program.
        unit.dirty = true;
        unit.pending.lose();
        unit.pending.push(undefined, true);
        this.callbacks.onError(config, error);
      }
    }
  }

  /**
   * Wait for delivery by the current project topologies. An evicted topology
   * can reject its wait during close. Only a current owner's failure counts.
   *
   * @evidence contracts/common.md#principled-implementation Each topology owns its barrier. If it fails, the exact registration must still own the config for the failure to affect the workspace.
   * @evidence contracts/common.md#clear-and-simple-design One join over the watched projects' barriers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No timer stands in for a topology's barrier.
   * @evidence contracts/common.md#meaningful-documentation The summary states what completion means.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The topologies own native delivery.
   * @evidence contracts/performance.md#efficient-algorithms One barrier per watched project, awaited together.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each wait must observe the current deliveries.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each wait holds its project registration until the topology settles its promise, including during close.
   */
  public async whenIdle(): Promise<void> {
    await Promise.all(
      [...this.units.values()].map(async (unit) => {
        try {
          await unit.topology?.whenIdle();
        } catch (error) {
          if (this.owns(unit)) throw error;
        }
      }),
    );
  }

  /**
   * Join evictions and close every remaining topology and session. Repeated
   * callers share the same completion and failures.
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
  public close(): Promise<void> {
    this.closed = true;
    return (this.closing ??= Promise.resolve().then(() => this.finishClose()));
  }

  /** Transfer each retired project to the shutdown join before closing any. */
  private async releaseRetired(): Promise<void> {
    const leaving = this.retired.map((unit) => {
      const eviction = Promise.resolve().then(() => this.evict(unit));
      this.evictions.add(eviction);
      return eviction;
    });
    this.retired.length = 0;
    try {
      const results = await Promise.allSettled(leaving);
      for (const result of results)
        if (result.status === "rejected") throw result.reason;
    } finally {
      for (const eviction of leaving) this.evictions.delete(eviction);
    }
  }

  /** Report each eviction failure to the project owner in release order. */
  private async evict({ config, topology, session }: Unit): Promise<void> {
    const report = (error: unknown) => this.callbacks.onError(config, error);
    try {
      await closeOwner(topology).catch(report);
    } finally {
      await closeOwner(session).catch(report);
    }
  }

  private async finishClose(): Promise<void> {
    const units = [...this.units.values(), ...this.retired];
    this.retired.length = 0;
    this.units.clear();
    this.reached.clear();
    const results = await Promise.allSettled([
      ...this.evictions,
      ...units.flatMap((unit) => [
        closeOwner(unit.topology),
        closeOwner(unit.session),
      ]),
    ]);
    const errors = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length !== 0)
      throw new AggregateError(
        errors,
        "ttsc: workspace project watch shutdown failed",
      );
  }

  /** A link can move before the old watch hears about it (#3381). */
  private reach(config: string, physical: string | null): Unit {
    if (this.closed) throw new Error("ttsc: workspace project watch closed");
    this.reached.add(config);
    const previous = this.units.get(config);
    if (previous?.physical === physical) return previous;
    if (previous !== undefined) this.retired.push(previous);
    const unit: Unit = {
      config,
      physical,
      delegated: [],
      dirty: true,
      pending: new PendingResidentCheckWatchChanges(),
    };
    this.units.set(config, unit);
    return unit;
  }

  private check(
    config: string,
    enqueue: NonNullable<RunBuildOptions["checkWorkspaceProjects"]>,
    physical: string | null,
  ): TtscBuildResult {
    const unit = this.reach(config, physical);
    if (stands(unit)) {
      if (unit.delegated.length !== 0) enqueue(config, unit.delegated);
      return unit.result;
    }
    unit.answering = undefined;
    // A notification for an edit made during this check marks it again.
    unit.dirty = false;
    unit.pending.take();
    unit.revision = unit.topology?.beginBuild();
    const observed = this.observe(config);
    let result: TtscBuildResult;
    try {
      try {
        result = this.operations.check(observed.options);
      } finally {
        unit.topology?.endBuild();
      }
    } catch (error) {
      unit.dirty = true;
      unit.pending.push(undefined, true);
      // No report follows, so `settle` lists a watched project whose
      // registration still waits for one; the next check reads what this
      // one missed.
      if (unit.topology !== undefined)
        unit.membership = { failed: true, revision: unit.revision };
      throw error;
    }
    // A sync check bypassed any existing resident session and drained its
    // pending deltas, so force a reload if a later async cycle resumes it.
    if (unit.session !== undefined) unit.pending.push(undefined, true);
    Object.assign(unit, observed.record(), {
      programFiles: result.programFiles,
      result,
    });
    if (unit.delegated.length !== 0) enqueue(config, unit.delegated);
    return result;
  }

  private async checkAsync(
    config: string,
    enqueue: NonNullable<RunBuildOptions["checkWorkspaceProjects"]>,
    physical: string | null,
  ): Promise<TtscBuildResult> {
    const unit = this.reach(config, physical);
    // A missing watch may have told nothing, so every input is compared before
    // the project's result or its Program is kept (samchon/ttsc#3905).
    if (unit.pending.lost) {
      await this.deliver(unit);
      if (this.closed) throw new Error("ttsc: workspace project watch closed");
    }
    if (stands(unit)) {
      // The answer covers this cycle alone.
      unit.pending.compare(false);
      if (unit.delegated.length !== 0) enqueue(config, unit.delegated);
      return unit.result;
    }
    // The process pool refuses a second lease for the same project argv.
    // Release the old session before its replacement can request one (#3381).
    if (this.retired.length !== 0) {
      await this.releaseRetired();
      if (this.closed) throw new Error("ttsc: workspace project watch closed");
    }
    // A resident session publishes through a watch registered before it reads,
    // as the consumer's own watch does, which leaves no registration window
    // for a second check to close (#2012). The one-shot lane cannot prove the
    // workspace-ownership inputs it consulted, so `settle` registers it.
    const registration =
      unit.topology === undefined && this.operations.createSession !== undefined
        ? await this.register(config, unit)
        : undefined;
    if (this.closed) throw new Error("ttsc: workspace project watch closed");
    // Taken after registration: a notification delivered before the listing
    // replied describes state this check reads anyway.
    unit.dirty = false;
    const change = unit.pending.take();
    const revision = unit.topology?.beginBuild();
    unit.revision = revision;
    // Every resident check of a listed project publishes through its watch,
    // not only the first: a captured publication would reach `settle`, whose
    // key comparison can start a reloading verification per cycle (#2012).
    const direct =
      this.operations.createSession !== undefined && unit.listed === true;
    const observed = this.observe(config, direct ? unit : undefined);
    let result: TtscBuildResult | undefined;
    try {
      result = await this.runUnitCheck(unit, observed.options, change);
      if (this.closed) throw new Error("ttsc: workspace project watch closed");
      Object.assign(unit, observed.record(), {
        programFiles: result.programFiles,
        result,
      });
    } finally {
      // Registration can fail together with session creation or the check.
      // The workspace queue reports a thrown check as a completed cycle,
      // so registration must still request its own recovery (#3348).
      const failed = result === undefined;
      if (!this.closed && (failed || registration === "refused")) {
        unit.dirty = true;
        unit.pending.push(undefined, true);
        // Settle a pending registration without a Program report (#2016).
        if (failed && unit.topology !== undefined)
          unit.membership = { failed: true, revision };
        if (registration === "refused") {
          unit.captured = undefined;
          // A refused refresh leaves a watch to repair. A thrown factory
          // leaves none, so repeating its retry would loop forever (#3313).
          if (unit.topology !== undefined || !unit.registrationRetryRequested) {
            unit.registrationRetryRequested = true;
            this.callbacks.onChange();
          }
        }
      }
    }
    if (direct) {
      // `settle` hands the watch this check's Program after the cycle's output,
      // as the consumer's watch does, so no sibling check waits for it.
      unit.membership = { programFiles: result.programFiles, revision };
    }
    if (unit.delegated.length !== 0) enqueue(config, unit.delegated);
    return result;
  }

  /**
   * Create a new project's watch and register it before its first check, whose
   * report answers the project's first membership.
   *
   * @returns Whether the watch registered. After a failed creation there is no
   *   watch. After a refused refresh the watch stays attached.
   */
  private async register(
    config: string,
    unit: Unit,
  ): Promise<"refused" | "watched"> {
    try {
      // The check that follows reads every directory after this registration
      // and reports its membership, which answers the root project in place of
      // a listing before and after it (#2016).
      await this.createTopology(config, unit).refresh(
        false,
        undefined,
        undefined,
        "reportFollows",
      );
      unit.listed = true;
      return "watched";
    } catch (error) {
      unit.pending.lose();
      if (!this.closed) this.callbacks.onError(config, error);
      return "refused";
    }
  }

  /** Create a project's watch and attach it to the project. */
  private createTopology(
    config: string,
    unit: Unit,
  ): NonNullable<Unit["topology"]> {
    return (unit.topology = this.operations.createTopology(
      {
        cacheDir: this.options.cacheDir,
        cwd: path.dirname(config),
        emit: false,
        files: [],
        tsconfig: config,
      },
      this.topologyCallbacks(unit),
    ));
  }

  /** Run one check whose start the caller noted, and note its end. */
  private async runUnitCheck(
    unit: Unit,
    options: RunBuildOptions,
    change: ResidentCheckWatchChange,
  ): Promise<TtscBuildResult> {
    if (this.closed) throw new Error("ttsc: workspace project watch closed");
    try {
      if (this.operations.createSession === undefined)
        return await this.operations.checkAsync(options);
      unit.answering = unit.session ??= this.operations.createSession();
      return await unit.session.run(options, change);
    } finally {
      unit.topology?.endBuild();
    }
  }

  /** Check a newly watched or republished project again, off the cycle. */
  private async verify(config: string, unit: Unit): Promise<void> {
    if (this.closed || unit.dirty) return;
    const revision = unit.topology?.beginBuild();
    const observed = this.observe(config);
    // An edit that landed before watchers registered produced no path delta
    // and may have touched tsconfig, plugin config or plugin contributors, so
    // reload the resident session to re-resolve and re-read from disk.
    const result = await this.runUnitCheck(unit, observed.options, {
      reload: true,
    });
    if (!this.owns(unit) || unit.dirty) return;
    const record = observed.record();
    if (record.captured !== undefined) {
      await this.publish(unit, record.captured);
      if (!this.owns(unit) || unit.dirty) return;
    }
    const programFilesChanged =
      result.programFiles !== undefined &&
      !sameStringList(result.programFiles, unit.programFiles);
    const resultChanged =
      unit.result === undefined ||
      result.status !== unit.result.status ||
      result.stdout !== unit.result.stdout ||
      result.stderr !== unit.result.stderr ||
      !sameStringList(record.delegated, unit.delegated) ||
      result.diagnostics.length !== unit.result.diagnostics.length ||
      (result.diagnostics.length !== 0 &&
        !isDeepStrictEqual(result.diagnostics, unit.result.diagnostics));
    // Replay and import tracking both consume the verified report, even
    // when its rendered text matches the first check (#3120).
    unit.result = result;
    unit.delegated = record.delegated;
    if (resultChanged || programFilesChanged)
      unit.programFiles = result.programFiles;
    if (
      programFilesChanged &&
      unit.topology !== undefined &&
      (result.programFiles?.length === 0 ||
        unit.topology.membershipRevision === revision)
    ) {
      await unit.topology.refresh(true, result.programFiles, revision);
      if (!this.owns(unit)) return;
    }
    if (resultChanged) this.callbacks.onChange();
  }

  /**
   * One delegated check's options, recording what it reports.
   *
   * @param config The project's config.
   * @param watched The project, when its registered watch receives the check's
   *   inputs before the check reads them; otherwise they are captured for
   *   `settle` to publish.
   */
  private observe(
    config: string,
    watched?: Unit,
  ): {
    options: RunBuildOptions;
    record(): Pick<Unit, "captured" | "delegated">;
  } {
    let delegated: readonly string[] = [];
    const captured: Captured = {};
    const topology = watched?.topology;
    const handlers: Pick<
      RunBuildOptions,
      | "onDescriptorInputs"
      | "onProjectInputs"
      | "onStaleWatchInputs"
      | "onWatchInputs"
      | "onWorkspaceInputs"
    > =
      watched === undefined || topology === undefined
        ? {
            onDescriptorInputs: (...inputs) => {
              captured.descriptorInputs = inputs;
            },
            onProjectInputs: (snapshot) => {
              captured.projectInputs = snapshot;
            },
            onWatchInputs: ((...inputs) => {
              // An intermediate root report leaves an earlier workspace in
              // force. An explicit empty workspace withdraws it (#3121).
              const prior = captured.watchInputs;
              if (inputs[2] === undefined && prior?.[2] !== undefined) {
                inputs[2] = prior[2];
                inputs[3] = prior[3];
              }
              captured.watchInputs = inputs;
            }) as TtscPluginSourceInputsHandler,
            onWorkspaceInputs: (inputs) => {
              captured.workspaceInputs = {
                ...captured.workspaceInputs,
                ...inputs,
              };
            },
          }
        : this.publication(watched, topology);
    return {
      options: {
        cacheDir: this.options.cacheDir,
        checkers: this.options.checkers,
        checkWorkspaceProjects: (_, configs) => {
          delegated = configs;
          return { diagnostics: [], status: 0, stderr: "", stdout: "" };
        },
        cwd: path.dirname(config),
        emit: false,
        ...handlers,
        quiet: true,
        // The check's Program answers its watch's membership (#1865).
        reportProgramFiles: true,
        singleThreaded: this.options.singleThreaded,
        tsconfig: config,
      },
      record: () => ({
        captured: watched === undefined ? captured : undefined,
        delegated,
      }),
    };
  }

  /**
   * A resident check's handlers publishing straight to its project's watch.
   *
   * Each publication completes before the check reads what it covers, as the
   * consumer's own watch publishes (#2012). The session itself merges and
   * proves the workspace-ownership inputs it consulted, and reports a stale one
   * through `onStaleWatchInputs`. Each publication is recorded under the key
   * `publish` compares, so a later cycle republishes only a moved input.
   */
  private publication(
    unit: Unit,
    topology: NonNullable<Unit["topology"]>,
  ): Pick<
    RunBuildOptions,
    | "onDescriptorInputs"
    | "onProjectInputs"
    | "onStaleWatchInputs"
    | "onWatchInputs"
  > {
    return {
      onDescriptorInputs: async (files, since) => {
        await topology.setDescriptorInputs(files, since);
        unit.published = { ...unit.published, descriptorInputs: files };
      },
      onProjectInputs: async (snapshot) => {
        await topology.setProjectInputs(snapshot);
        unit.published = {
          ...unit.published,
          projectInputs: snapshot,
          projectInputsKey: JSON.stringify(snapshot),
        };
      },
      onStaleWatchInputs: () => this.changed(unit),
      onWatchInputs: (async (
        ...inputs: Parameters<AsyncWatchTopology["setExtraInputs"]>
      ) => {
        await topology.setExtraInputs(...inputs);
        rememberPluginInputs(unit, inputs);
      }) as TtscPluginSourceInputsHandler,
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
    if (captured.descriptorInputs !== undefined) {
      const [descriptorInputs, since] = captured.descriptorInputs;
      // A watch that was told nothing follows none.
      const followed = unit.published?.descriptorInputs ?? [];
      if (!sameStringList(descriptorInputs, followed)) {
        await topology.setDescriptorInputs(descriptorInputs, since);
        if (this.closed) return false;
        unit.published = { ...unit.published, descriptorInputs };
        moved = true;
      }
    }
    if (captured.watchInputs !== undefined) {
      const [roots, , workspace, repaired] = captured.watchInputs;
      if (
        !sameStringList(roots, unit.published?.pluginRoots) ||
        (workspace !== undefined &&
          (repaired?.some((anchor) => Object.hasOwn(workspace, anchor)) ||
            !isDeepStrictEqual(workspace, unit.published?.pluginWorkspace)))
      ) {
        await topology.setExtraInputs(...captured.watchInputs);
        if (this.closed) return false;
        rememberPluginInputs(unit, captured.watchInputs);
        moved = true;
      }
    }
    return moved;
  }

  /** The same config can return with a new session during retirement. */
  private owns(unit: Unit): boolean {
    return !this.closed && this.units.get(unit.config) === unit;
  }

  private topologyCallbacks(unit: Unit): WatchTopologyWorkerProtocol.Callbacks {
    const session = () => (this.owns(unit) ? unit.answering : undefined);
    // The launcher groups notifications by this registration, even after
    // another project with the same config takes its place (#3294).
    const flush = () => this.deliver(unit);
    return {
      mayMissChanges: () => unit.pending.lost,
      onCompared: (reached) => unit.pending.compare(reached),
      onCovered: () => unit.pending.regain(),
      onError: (location, error, reload) => {
        if (!this.owns(unit)) return;
        unit.pending.lose(reload);
        this.callbacks.onError(location, error);
      },
      onFailure: (error) => {
        if (this.owns(unit)) this.callbacks.onFailure(error);
      },
      onInputChange: (change) => this.changed(unit, change, false, flush),
      onMembershipCandidates: async (paths) =>
        (await session()?.membership?.(paths)) ?? "unknown",
      onProjectInputWatchUnavailable: (roots) => {
        if (!this.owns(unit)) return;
        unit.pending.lose();
        this.callbacks.onProjectInputWatchUnavailable?.(roots);
      },
      onRepeatedRewrite: async (file) =>
        (await session()?.judgeRewrite?.(file)) ?? "unknown",
      onTopologyChange: () => this.changed(unit, undefined, true, flush),
      onUnresolvedLookups: async () => session()?.unresolvedLookups?.(),
    };
  }

  /** Receive what a project's watch still queues, while the project stands. */
  private async deliver(unit: Unit): Promise<void> {
    if (!this.owns(unit)) return;
    try {
      await unit.topology?.flushNotifications();
    } catch (error) {
      if (this.owns(unit)) throw error;
    }
  }

  /** Mark a project changed and request a cycle. */
  private changed(
    unit: Unit,
    change?: WatchInputChange,
    reload = false,
    flush?: () => Promise<void>,
  ): void {
    if (!this.owns(unit)) return;
    unit.pending.push(change, reload);
    unit.dirty = true;
    this.callbacks.onChange(change, flush);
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
     * @param change What its watch heard, when that asks for the cycle. It
     *   tells when the wait of the batch began.
     * @param flush The same function for every notification from one watch. A
     *   cycle requested by a check has no worker batch to deliver.
     * @evidence contracts/common.md#principled-implementation Only watch notifications supply a delivery request. A retired watch cannot delay a new batch or fail its replacement.
     * @evidence contracts/common.md#clear-and-simple-design The launcher's trigger already coalesces requests into one cycle.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Every observed change is forwarded; none is dropped as redundant here.
     * @evidence contracts/common.md#meaningful-documentation The summary states the requested action.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The signature performs no native operation.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature grants no reuse.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource.
     */
    onChange(change?: WatchInputChange, flush?: () => Promise<void>): void;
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
    /**
     * A delegated project's watch can no longer observe some project-input
     * roots.
     *
     * @param roots The roots that became unobserved.
     * @evidence contracts/common.md#principled-implementation An observation loss in a delegated project is reported as the consumer's own topology reports it.
     * @evidence contracts/common.md#clear-and-simple-design The launcher prints it with the same line as its own topology's loss.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A lost lane is reported instead of left silent.
     * @evidence contracts/common.md#meaningful-documentation The summary states when it is called and the parameter what it names.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The signature performs no native operation.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature grants no reuse.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource.
     */
    onProjectInputWatchUnavailable?(roots: readonly string[]): void;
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
    createSession?(): WorkspaceSession;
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
      | "beginBuild"
      | "close"
      | "endBuild"
      | "flushNotifications"
      | "followUnresolvedImports"
      | "membershipRevision"
      | "refresh"
      | "setDescriptorInputs"
      | "setExtraInputs"
      | "setProjectInputs"
      | "whenIdle"
    >;
  }
}

/** A synchronous refusal must not prevent a sibling from closing. */
async function closeOwner(owner?: { close(): Promise<void> }): Promise<void> {
  await owner?.close();
}

/**
 * Whether a project's stored result still answers for it. A watch that lost
 * something may leave an edit unreported, so its silence proves nothing.
 */
function stands(unit: Unit): unit is Unit & { result: TtscBuildResult } {
  return (
    !unit.dirty && !unit.pending.mayMissChanges && unit.result !== undefined
  );
}

/** Remember accepted roots and workspace data without the identity store. */
function rememberPluginInputs(
  unit: Unit,
  [roots, , workspace]: Parameters<AsyncWatchTopology["setExtraInputs"]>,
): void {
  unit.published = {
    ...unit.published,
    pluginRoots: roots,
    pluginWorkspace: workspace ?? unit.published?.pluginWorkspace,
  };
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

/** Topologies that share one watch thread, whatever the number of projects. */
function createSharedTopologies(): WorkspaceProjectWatch.Operations["createTopology"] {
  const thread = new SharedWatchTopologyThread();
  return (options, callbacks) =>
    new AsyncWatchTopology(options, callbacks, thread.connect);
}

/** What a delegated project uses of its session; not every one is resident. */
type WorkspaceSession = Pick<ResidentCheckWatchSession, "close" | "run"> &
  Partial<
    Pick<
      ResidentCheckWatchSession,
      "judgeRewrite" | "membership" | "unresolvedLookups"
    >
  >;

/** Inputs one delegated check reported, awaiting publication. */
interface Captured {
  descriptorInputs?: Parameters<AsyncWatchTopology["setDescriptorInputs"]>;
  projectInputs?: ITtscProjectInputSnapshot;
  watchInputs?: Parameters<AsyncWatchTopology["setExtraInputs"]>;
  workspaceInputs?: Readonly<Record<string, string>>;
}

/** One delegated project's stored check and watch. */
interface Unit {
  captured?: Captured;
  readonly config: string;
  readonly physical: string | null;
  delegated: readonly string[];
  dirty: boolean;
  /** The watch registered, so a resident check publishes through it. */
  listed?: boolean;
  /**
   * What a check reported for `settle` to hand the watch: its Program files at
   * the revision it saw, none for a listing, or that it threw.
   */
  membership?: {
    failed?: boolean;
    programFiles?: readonly string[];
    revision?: number;
  };
  pending: PendingResidentCheckWatchChanges;
  programFiles?: readonly string[];
  published?: {
    descriptorInputs?: readonly string[];
    projectInputs?: ITtscProjectInputSnapshot;
    projectInputsKey?: string;
    pluginRoots?: readonly string[];
    pluginWorkspace?: Parameters<AsyncWatchTopology["setExtraInputs"]>[2];
  };
  /** A check requested a retry while this project had no working watch. */
  registrationRetryRequested?: boolean;
  result?: TtscBuildResult;
  revision?: number;
  session?: WorkspaceSession;
  /**
   * The session, if the last check ran through it. After a check that ran once,
   * the session's hosts hold what an earlier one read.
   */
  answering?: WorkspaceSession;
  topology?: ReturnType<WorkspaceProjectWatch.Operations["createTopology"]>;
}
