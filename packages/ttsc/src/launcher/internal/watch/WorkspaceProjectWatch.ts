import path from "node:path";

import type { RunBuildOptions } from "../../../compiler/internal/build/RunBuildOptions";
import { runBuild } from "../../../compiler/internal/build/runBuild";
import { withWorkspaceInputFiles } from "../../../compiler/internal/build/withWorkspaceInputFiles";
import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import type { TtscPluginSourceInputsHandler } from "../../../structures/internal/TtscSingleFileEmitOptions";
import { createWorkspaceProjectChecks } from "../createWorkspaceProjectChecks";
import { AsyncWatchTopology } from "./AsyncWatchTopology";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";

/**
 * Run a watch cycle's delegated workspace project checks as a one-shot check
 * runs them, and watch each delegated project so a change to it starts a cycle.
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
 * @evidence contracts/common.md#principled-implementation Delegated configs come from the checks' own reports and each is checked by the one-shot check, so watch and one-shot report the same projects with the same output; reuse rests on each project's own topology notifications.
 * @evidence contracts/common.md#clear-and-simple-design One owner holds per-project results, delegations and topologies; createWorkspaceProjectChecks keeps queueing, cycle claims and output assembly for both lanes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unregistered and republished projects are checked again after registration instead of being assumed unchanged; a project whose watch cannot register is checked on every cycle.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs state reuse, replay, closing and the registration window the second check closes.
 * @evidence contracts/portability.md#os-neutral-implementation Each project's watch is an AsyncWatchTopology, which owns native identity and backend policy; this owner handles config paths as the checks report them.
 * @evidence contracts/performance.md#efficient-algorithms A cycle runs a delegated check only for a new or changed project; an unchanged project costs one replay. A project's second check runs once per registration or changed publication.
 * @evidence contracts/performance.md#reuse-equivalent-work A stored result stands for a project until its own inputs change, which is the one-shot check's result for unchanged inputs.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Results, delegations and topologies are held per reached project and released once no cycle reaches it; close awaits every topology's closure.
 */
export class WorkspaceProjectWatch {
  private readonly units = new Map<string, WorkspaceProjectWatch.Unit>();
  private reached = new Set<string>();
  private closed = false;

  /**
   * @param options The base options every delegated check and watch receives.
   * @param callbacks Change requests, errors and terminal topology failures.
   * @param operations The delegated checks and topology factory; the defaults
   *   run real one-shot checks and worker topologies.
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
      createTopology: (options, callbacks) =>
        new AsyncWatchTopology(options, callbacks),
    },
  ) {}

  /** The delegated-check hook for one watch cycle. */
  public checks(): NonNullable<RunBuildOptions["checkWorkspaceProjects"]> {
    return createWorkspaceProjectChecks(this.options, (config, enqueue) =>
      this.check(config, enqueue),
    );
  }

  /**
   * Register, publish and verify the projects this cycle reached, and close
   * the rest. Call after each cycle, before the next one starts.
   */
  public async settle(): Promise<void> {
    const reached = this.reached;
    this.reached = new Set();
    for (const [config, unit] of [...this.units])
      if (!reached.has(config)) {
        this.units.delete(config);
        await unit.topology
          ?.close()
          .catch((error: unknown) => this.callbacks.onError(config, error));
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
        }
        const republished = await this.publish(unit, captured);
        // A membership change since the check already marked the project; the
        // worker applies the report only at the revision the check saw.
        if (!fresh && unit.topology.membershipRevision === unit.revision)
          await unit.topology.refresh(true, undefined, unit.revision);
        if (fresh || republished) await this.verify(config, unit);
      } catch (error) {
        if (this.closed) return;
        // Without a registered watch, only a fresh check can stand for it.
        unit.dirty = true;
        this.callbacks.onError(config, error);
      }
    }
  }

  /** Wait until every project topology has delivered its notifications. */
  public async whenIdle(): Promise<void> {
    await Promise.all(
      [...this.units.values()].map((unit) => unit.topology?.whenIdle()),
    );
  }

  /** Close every project topology, rejecting with any closing failure. */
  public async close(): Promise<void> {
    this.closed = true;
    const units = [...this.units.values()];
    this.units.clear();
    const results = await Promise.allSettled(
      units.map((unit) => unit.topology?.close()),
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
    this.reached.add(config);
    let unit = this.units.get(config);
    if (unit === undefined) {
      unit = { delegated: [], dirty: true };
      this.units.set(config, unit);
    }
    if (!unit.dirty && unit.result !== undefined) {
      if (unit.delegated.length !== 0)
        enqueue(config, unit.delegated, unit.owner);
      return unit.result;
    }
    // A notification for an edit made during this check marks it again.
    unit.dirty = false;
    unit.revision = unit.topology?.membershipRevision;
    const observed = this.observe(config);
    const result = this.operations.check(observed.options);
    Object.assign(unit, observed.record(), { result });
    if (unit.delegated.length !== 0)
      enqueue(config, unit.delegated, unit.owner);
    return result;
  }

  /** Check a newly watched or republished project again, off the cycle. */
  private async verify(
    config: string,
    unit: WorkspaceProjectWatch.Unit,
  ): Promise<void> {
    if (unit.dirty) return;
    const observed = this.observe(config);
    const result = await this.operations.checkAsync(observed.options);
    if (this.closed || this.units.get(config) !== unit || unit.dirty) return;
    const record = observed.record();
    if (record.captured !== undefined)
      await this.publish(unit, record.captured);
    if (
      unit.result === undefined ||
      result.status !== unit.result.status ||
      result.stdout !== unit.result.stdout ||
      result.stderr !== unit.result.stderr ||
      record.delegated.join("\n") !== unit.delegated.join("\n")
    ) {
      Object.assign(unit, record, { captured: undefined, result });
      this.callbacks.onChange();
    }
  }

  /** One delegated check's options, recording what it reports. */
  private observe(config: string): {
    options: RunBuildOptions;
    record(): Pick<
      WorkspaceProjectWatch.Unit,
      "captured" | "delegated" | "owner"
    >;
  } {
    let delegated: readonly string[] = [];
    let owner: string | undefined;
    const captured: WorkspaceProjectWatch.Captured = {};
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
  private async publish(
    unit: WorkspaceProjectWatch.Unit,
    captured: WorkspaceProjectWatch.Captured,
  ): Promise<boolean> {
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
        unit.published = { ...unit.published, watchInputsKey: key };
        moved = true;
      }
    }
    return moved;
  }

  private topologyCallbacks(
    unit: WorkspaceProjectWatch.Unit,
  ): WatchTopologyWorkerProtocol.Callbacks {
    const changed = (): void => {
      if (this.closed) return;
      unit.dirty = true;
      this.callbacks.onChange();
    };
    return {
      onError: (location, error) => this.callbacks.onError(location, error),
      onFailure: (error) => this.callbacks.onFailure(error),
      onInputChange: changed,
      onTopologyChange: changed,
    };
  }
}

export namespace WorkspaceProjectWatch {
  /** What the watch reports to the launcher's cycle owner. */
  export interface Callbacks {
    /** A delegated project changed; run another cycle. */
    onChange(): void;
    /** A delegated project's watch reported or met an error. */
    onError(location: string, error: unknown): void;
    /** A delegated project's watch thread failed for good. */
    onFailure(error: unknown): void;
  }

  /** The delegated checks and the topology factory. */
  export interface Operations {
    check(options: RunBuildOptions): TtscBuildResult;
    checkAsync(options: RunBuildOptions): Promise<TtscBuildResult>;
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

  /** Inputs one delegated check reported, awaiting publication. */
  export interface Captured {
    projectInputs?: ITtscProjectInputSnapshot;
    watchInputs?: Parameters<AsyncWatchTopology["setExtraInputs"]>;
    workspaceInputs?: Readonly<Record<string, string>>;
  }

  /** One delegated project's stored check and watch. */
  export interface Unit {
    captured?: Captured;
    delegated: readonly string[];
    dirty: boolean;
    owner?: string;
    published?: {
      projectInputs?: ITtscProjectInputSnapshot;
      projectInputsKey?: string;
      watchInputsKey?: string;
    };
    result?: TtscBuildResult;
    revision?: number;
    topology?: ReturnType<Operations["createTopology"]>;
  }
}
