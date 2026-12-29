import fs from "node:fs";
import path from "node:path";

import { systemTempOutsideProject } from "../../../internal/systemTempOutsideProject";
import { LateLoads } from "../../../launcher/internal/watch/LateLoads";
import type { WatchMembershipAnswer } from "../../../launcher/internal/watch/WatchMembershipAnswer";
import { touchPluginCacheEntryInUse } from "../../../plugin/internal/source/touchPluginCacheEntryInUse";
import type { ITtscLoadedNativePlugin } from "../../../structures/internal/ITtscLoadedNativePlugin";
import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import { settleAll } from "../../../system/process/settleAll";
import type { ResidentCheckLookups } from "../ResidentCheckLookups";
import { ResidentCheckProcess } from "../ResidentCheckProcess";
import type { ResidentCheckProcessOptions } from "../ResidentCheckProcessOptions";
import { ResidentCheckProcessPool } from "../ResidentCheckProcessPool";
import { type ResidentCheckRequest } from "../ResidentCheckRequest";
import type { ResidentCheckResult } from "../ResidentCheckResult";
import { SourceImports } from "../input/SourceImports";
import { resolveCompileHost } from "../resolveCompileHost";
import { runNativeCheckWithObservations } from "../runNativeCheckWithObservations";
import { SidecarEnvironment } from "../sharedHost/SidecarEnvironment";
import { assertSharedHostCompatibility } from "../sharedHost/assertSharedHostCompatibility";
import { spawnNative } from "../spawnNative";
import type { BuildEdges } from "./BuildEdges";
import { BuildExecution } from "./BuildExecution";
import { BuildTiming } from "./BuildTiming";
import { CompilerInputs } from "./CompilerInputs";
import { CompilerProgramFiles } from "./CompilerProgramFiles";
import { JoiningSourceScan } from "./JoiningSourceScan";
import { NativePluginArguments } from "./NativePluginArguments";
import { PassthroughFlags } from "./PassthroughFlags";
import type { ResidentCheckWatchChange } from "./ResidentCheckWatchChange";
import type { RunBuildOptions } from "./RunBuildOptions";
import { TsgoArguments } from "./TsgoArguments";
import { WatchBuildInfo } from "./WatchBuildInfo";
import { WatchInputPublication } from "./WatchInputPublication";
import { WorkspaceCheckReports } from "./WorkspaceCheckReports";
import { appendBuildOutput } from "./appendBuildOutput";
import { bufferResidentCheckEntryRequests } from "./bufferResidentCheckEntryRequests";
import { normalizeBuildOutput } from "./normalizeBuildOutput";
import { planResidentCheckEntries } from "./planResidentCheckEntries";
import { publishConsultedWorkspaceInputs } from "./publishConsultedWorkspaceInputs";
import { publishHostInputs } from "./publishHostInputs";
import { residentCheckNeedsRecovery } from "./residentCheckNeedsRecovery";
import { residentCheckRequest } from "./residentCheckRequest";
import { rootResultStands } from "./rootResultStands";
import { shouldRefreshProjectInputTopology } from "./shouldRefreshProjectInputTopology";
import { takeResidentCheckEntryRequest } from "./takeResidentCheckEntryRequest";
import { withWorkspaceInputFiles } from "./withWorkspaceInputFiles";

/**
 * Watch coordinator for retained project selection, resident check hosts and
 * upstream incremental state across both analysis and emitting watch cycles.
 *
 * The selected project and compatible check-stage processes stay resident
 * across ordinary source and data edits in both `--noEmit --watch` and emitting
 * `--watch` sessions. Compiler-only membership changes retain selection and
 * sidecars while invalidating their Programs. Config, plugin contributor and
 * declared reload-input changes reset the session. Pure Program-source edits
 * reuse the already published project-input topology without re-spawning native
 * `project-inputs` discovery. In an analysis cycle, resident-capable transform
 * hosts also retain their Programs. An eligible linked check and transform use
 * the same resident Program. Other transform hosts run their `check` verb once
 * per cycle. Emitting cycles run resident checks first, then emit through
 * transform hosts or upstream incremental `tsgo` state (`emit.tsbuildinfo`). A
 * transform host that declares `residentBuild` answers that emit from its
 * resident process, also when it combines several workspace projects'
 * transforms; any other one runs its `build` once per cycle.
 *
 * Where the installed compiler checks or emits by itself, ttsc's compile host
 * answers from a Program it keeps, if it holds the same compiler. An edit then
 * starts no process and costs the files it affects (samchon/ttsc#2601).
 * Otherwise the compiler starts once per cycle with upstream incremental state.
 * Each cycle proves the installed compiler first, and another one resets the
 * session (samchon/ttsc#2729). A new change time alone is no other compiler:
 * the content decides then, and the first cycle has read it while the hosts
 * worked (samchon/ttsc#4051).
 *
 * No host ends because the watch rests: an edit after a long pause then costs
 * what every other one does, and the Programs stay in memory meanwhile
 * (samchon/ttsc#2893). A host ends with the session, with a reset, after a
 * failure and where another one takes its place.
 *
 * The watch launcher must serialize cycles and use reload when invocation
 * selection or startup environment changes. A session does not independently
 * compare every option/environment field before reusing its cached context.
 * `TTSC_WATCH_DEBUG_INPUTS` reports why selection is reset and the active
 * sidecar count being retired, distinguishes a failed resident transport, and
 * names each resident reply's telemetry, each recovery check and the private
 * incremental-state directory.
 *
 * @evidence contracts/common.md#principled-implementation Stable invocation and serialized cycles let resident checks and transforms retain their Programs across compatible edits. The shared no-emit plan selects one resident host for both stages when the same Program qualifies. Program invalidation keeps the selected execution and sidecars. Explicit reload and changed physical project-input topology reset selection. Initial capture and warm refresh await publication before retaining topology, and warm refresh publishes declared aliases even when physical dependencies match.
 * @evidence contracts/common.md#clear-and-simple-design The session owns selected execution, dependency snapshot, process identities and per-entry delivery buffers while shared BuildExecution owns one-shot phase and failure policy. Initial capture wraps the existing discovery callback, and warm refresh joins discovery, comparison and watch registration without another topology owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Capability-aware residency retains the actual transport-failure one-shot path and distinct configured check positions. Pending or rejected registration cannot restamp topology, and unchanged physical dependencies cannot bypass declared-alias publication.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state supported lanes, reset causes and the caller's serialization/stable-invocation premise; private capture and refresh prose distinguish committed topology, physical comparison and declared-alias publication, while run and dispose document lifecycle effects.
 * @evidence contracts/portability.md#os-neutral-implementation Native filesystem checks, cache touch helpers and child creation retain selected binary paths and delegated executable/argv/environment handling. BuildExecution owns native discovery and path normalization; initial capture forwards its snapshot without native operations and warm comparison preserves physical and declared representations.
 * @evidence contracts/performance.md#efficient-algorithms Per-cycle planning and key serialization process configured entries. Standalone entries accumulate buffered edits, while the shared host consumes one normalized request directly. Startup environment construction runs when a process is acquired. Sorting/comparison bytes, native cache observations, subscribed input discovery and delegated checks add work. Warm source-only edits skip native project-input discovery and publication. Accumulated output can repeatedly copy earlier phase text.
 * @evidence contracts/performance.md#reuse-equivalent-work Process keys include binary/name/argv/compiler payload, while stable invocation context and reload guard the remaining startup inputs. Resident check hosts serve both analysis and emitting watch cycles, and upstream incremental state (`check.tsbuildinfo` / `emit.tsbuildinfo`) carries direct TypeScript-Go checks and emits across cycles. Accepted snapshots serve warm topology comparison only after watch registration completes and are reused without rediscovery across pure source edits. Emitting transform hosts reuse descriptor and plugin selection; one that declares `residentBuild` also keeps its process, and any other loads a fresh native Program.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A private directory survives reload. Disposal and close remove it while its captured identity holds. Another writer discards private emit state before writing. The session keeps one whole list for failed commands until replacement, invalidation or reset. Reset drops active maps, execution and snapshots. Retiring children and join promises remain until settlement. Unknown joins retain rejection and prevent replacement. Configured checks bound active keys. Accumulated paths collapse into invalidation at a fixed limit. Repeated disposal chains have no independent ceiling.
 */
export class ResidentCheckWatchSession {
  private execution:
    | ReturnType<typeof BuildExecution.resolveExecutionContext>
    | undefined;

  /** A linked host has one cache record regardless of its registration count. */
  private readonly binaries = new Set<string>();

  /** Undelivered changes keyed by configured check position, not process key. */
  private readonly pendingChanges = new Map<number, ResidentCheckRequest>();

  /** Resident identity of the one host that serves this session's emits. */
  private emitHostKey: string | undefined;

  /** Resident identity of the host that stands for the installed compiler. */
  private compilerHostKey: string | undefined;

  /** False once a compiler host declined, or ended before its first answer. */
  private compilerHostServes = true;

  /** What decided the selected execution's compiler. */
  private compilerInputs = new CompilerInputs();

  /** Settles once the content of that compiler was read. It never rejects. */
  private compilerRead: Promise<void> = Promise.resolve();

  /** Cancels a pending deferred compiler read when the session resets/closes. */
  private cancelCompilerRead: (() => void) | undefined;

  /** Latest normalized dependency population, plus declared watch aliases. */
  private projectInputs: ITtscProjectInputSnapshot | undefined;

  /** Sorted paths workspace ownership consulted, watched beside the rules'. */
  private workspaceInputFiles: readonly string[] = [];

  /**
   * Limits the cycles asked for because a consulted path moved while it was
   * read. A cycle that throws resets the session before the next one, so this
   * count outlasts a reset.
   */
  private readonly lateWorkspaceLoads = new LateLoads();
  private entrySources: readonly string[] = [];
  private workspaceSources: readonly string[] = [];
  private entryWorkspace: Parameters<
    NonNullable<RunBuildOptions["onWatchInputs"]>
  >[2];

  /**
   * Sidecars acquired for the stable invocation, dedicated or leased from the
   * shared pool; reset releases every key.
   */
  private readonly processes = new Map<
    string,
    ResidentCheckProcessPool.Process
  >();
  private readonly retiringProcesses =
    new Set<ResidentCheckProcessPool.Process>();
  private retirement: Promise<void> = Promise.resolve();
  private closed = false;
  private generation = 0;

  /**
   * The resident host that can tell whether a path moves its Program's
   * membership, once one answered a check with its Program files.
   */
  private membershipHost: ResidentCheckProcessPool.Process | undefined;

  /**
   * The hosts that answered the last cycle's checks and emits and can tell
   * where their Program's unresolved imports are looked for, the latest last.
   * One that ended is not among them.
   */
  private lookupHosts: readonly ResidentCheckProcessPool.Process[] = [];

  /**
   * The hosts that answer `candidates` about the texts of their Program, each
   * with the entry whose undelivered changes it takes next.
   */
  private readonly textHosts = new WeakMap<
    ResidentCheckProcessPool.Process,
    number
  >();

  /**
   * The hosts that read the sources for the last cycle. Undefined when somebody
   * else did who cannot be asked any more: a process that ran once, a host that
   * ended, or a cycle that threw or never selected a project.
   */
  private readers: Set<ResidentCheckProcessPool.Process> | undefined;

  /** Settles once the last cycle has ended. It never rejects. */
  private cycle: Promise<void> = Promise.resolve();

  /** The upstream incremental state of this session's checks and emits. */
  private readonly buildInfo = new WatchBuildInfo();

  /** Whether an emit's changes may bring in a source, told before it runs. */
  private readonly joining = new JoiningSourceScan();

  /** Import redirects for emit planning and failed reports (#3537). */
  private redirected: ReturnType<typeof SourceImports.redirects>;

  /** The last whole list while this selection and membership stand (#3532). */
  private readonly lastProgramFile: {
    files: readonly string[] | undefined;
    mayJoin?: (files: readonly string[]) => boolean;
  } = { files: undefined };

  /**
   * The root project's own result of the last cycle, before its delegated
   * workspace checks, with the check report those checks follow and whether the
   * cycle's emit wrote current outputs. An emitting cycle's result carries the
   * Program files its emit reported. Only that generation's cycle in which
   * nothing but a delegated project changed may reuse it.
   */
  private root:
    | {
        checked: TtscBuildResult;
        emitted: boolean;
        generation: number;
        result: TtscBuildResult;
      }
    | undefined;

  /** Whether the current cycle reused {@link root} instead of checking. */
  private replayed = false;

  /** A withdrawal waiting for a completed cycle to reach the watch. */
  private filesWithdrawn = false;

  /**
   * Create a session with no selection yet.
   *
   * @param pool Processes the watch shares among its sessions. A check host
   *   that declares `residentCheckProjects` leases its process there, so every
   *   project of the watch with the same host and environment shares one
   *   process. Any other host gets a dedicated process, which the pool starts
   *   too; without a pool the session starts it itself.
   * @param edges Answers in place of the programs every cycle would start.
   */
  public constructor(
    private readonly pool?: ResidentCheckProcessPool,
    private readonly edges?: BuildEdges,
  ) {}

  /**
   * Run one serialized watch cycle through the shared build/check policies.
   * Options identifying the invocation and startup environment must remain
   * stable until reload; callers must not run overlapping cycles.
   *
   * The first cycle, and any cycle after `change.reload`, resolves the project
   * and plugins. Compatible check entries then stay resident across both
   * analysis and emitting cycles. A combined analysis cycle routes both stages
   * through the planned resident host. Otherwise, transform hosts run their
   * resident or one-shot `check` after the check stage. Direct `tsgo` emits run
   * incrementally through private `emit.tsbuildinfo`. An emitting transform
   * host emits through `build-serve` when it can, or loads a fresh Program. A
   * resident process that fails is retired and its entry falls back to the
   * one-shot check for that cycle. Plugin and project watch handoffs complete
   * before checks begin; reused topology is republished through the same
   * completion boundary. A cycle in which only a delegated workspace project
   * changed reuses the root project's own result and runs only the delegated
   * checks, as long as the root's outputs are current, the way tsc's watch does
   * no work for a project none of whose inputs changed.
   *
   * If a resident withdrew its list and no producer supplied a replacement, the
   * watch gets an empty array to release its copy and list independently
   * (#3522). An omitted report alone leaves the watch's copy reusable. A failed
   * compiler's uncounted list must repeat a whole list for the same Program.
   * Only certified edits can keep that proof (#3532).
   *
   * @evidence contracts/common.md#principled-implementation Analysis and emitting cycles share one-shot diagnostic/failure policy: check-stage sidecars stay resident on both lanes, direct `tsgo` checks and emits use private upstream build info, only an emitting transform host without `residentBuild` loads a fresh native Program, and reload, missing binaries and changed normalized dependency topology cold-resolve the next execution.
   * @evidence contracts/common.md#clear-and-simple-design The cycle separates setup/reuse, topology refresh, ordered checks and final diagnostics/timing, delegating each phase to its owning shared operation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Failed resident transport retires that process and uses the established real check command; the fallback neither drops forwarded compiler options nor converts a nonzero check into success.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs document serialization, stable startup inputs, reload and failed-sidecar behavior instead of claiming arbitrary option changes are handled automatically.
   * @evidence contracts/portability.md#os-neutral-implementation Native binary existence and cache freshness use filesystem helpers; all commands preserve selected cwd and use native process/environment abstractions without shell interpolation.
   * @evidence contracts/performance.md#efficient-algorithms The first cycle reads the compiler once while it waits for its hosts. Warm cycles stat compiler inputs and read the compiler only behind a moved stamp. A replaced compiler, missing binary or changed topology resets selection. Running hosts need no launch environment. Only eligible fallback commands request incremental paths. A failed list comparison or missing report can require scanning changed sources and indexing the previous members. Planning processes each entry and its pending paths. Publication, native work and merging scale with inputs and output bytes.
   * @evidence contracts/performance.md#reuse-equivalent-work Selected context and capable check hosts survive stable cycles. Shared analysis runs both stages on one Program; a change request updates it or a standalone resident according to the actual watch delta. Direct `tsgo` checks and emits carry private incremental state. An emitting transform host is asked through `build-serve` or loads a fresh Program. Reload and topology transitions reset selection. A delegated-only change reuses the root's own result and current outputs within the same generation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The session joins a failed or displaced host before replacement or fallback. Reset clears active state but retains unconfirmed ownership and its rejection. Only the active generation can start a fallback or publish lookup hosts. Unconsumed path sets collapse into an invalidation past a fixed count while an earlier entry repeatedly fails. Child close does not certify descendants.
   */
  public async run(
    options: RunBuildOptions,
    change: ResidentCheckWatchChange = {},
  ): Promise<TtscBuildResult> {
    let ended!: () => void;
    this.cycle = new Promise((resolve) => (ended = resolve));
    try {
      if (change.invalidate || (!change.delegated && !change.complete))
        CompilerProgramFiles.remember(this.lastProgramFile, []);
      const result = await this.runPublished(options, change);
      // No producer replaced the report. Carry it across this omission only
      // if these edits cannot have extended it.
      const { files, mayJoin } = this.lastProgramFile;
      if (files && mayJoin)
        CompilerProgramFiles.remember(
          this.lastProgramFile,
          mayJoin(files) ? [] : files,
        );
      if (!this.filesWithdrawn) return result;
      this.filesWithdrawn = false;
      return result.programFiles === undefined
        ? { ...result, programFiles: [] }
        : result;
    } catch (error) {
      CompilerProgramFiles.remember(this.lastProgramFile, []);
      this.readers = undefined;
      throw error;
    } finally {
      // The next cycle may have to compare with it.
      await this.compilerRead;
      ended();
    }
  }

  /** Run one cycle and watch the workspace inputs it consulted. */
  private async runPublished(
    options: RunBuildOptions,
    change: ResidentCheckWatchChange,
  ): Promise<TtscBuildResult> {
    // The checks and the emit's transform plan each publish what they
    // consulted; the cycle watches all of it.
    const consulted: Readonly<Record<string, string>>[] = [];
    const reported = options.onWorkspaceInputs;
    const publish = options.onWatchInputs;
    options = {
      ...options,
      lastProgramFile: this.lastProgramFile,
      ...(publish === undefined
        ? {}
        : {
            onWatchInputs: (
              ...args: Parameters<NonNullable<RunBuildOptions["onWatchInputs"]>>
            ) => {
              this.entrySources = args[0];
              this.workspaceSources = [];
              this.entryWorkspace = args[2];
              return publish(args[0], args[1], args[2], args[3]);
            },
            onWorkspaceSources: (
              ...args: Parameters<NonNullable<RunBuildOptions["onWatchInputs"]>>
            ) => {
              const [directories, identities, workspace, repaired] = args;
              if (
                workspace === undefined &&
                directories.length === this.workspaceSources.length &&
                directories.every(
                  (source, index) => source === this.workspaceSources[index],
                )
              )
                return;
              const generation = this.generation;
              return Promise.resolve(
                publish(
                  [...new Set([...this.entrySources, ...directories])],
                  identities ?? this.execution?.identities,
                  workspace === undefined && directories.length !== 0
                    ? undefined
                    : { ...this.entryWorkspace, ...workspace },
                  repaired,
                ),
              ).then(() => {
                this.assertOpen(generation);
                this.workspaceSources = directories;
              });
            },
          }),
      onWorkspaceInputs: (inputs) => {
        consulted.push(inputs);
        reported?.(inputs);
      },
    };
    this.replayed = false;
    try {
      return await this.runCycle(options, change);
    } finally {
      // Failed plugin selection still publishes the inputs needed for repair.
      if (!this.replayed && !this.closed)
        await this.publishWorkspaceInputs(options, consulted);
    }
  }

  private async runCycle(
    options: RunBuildOptions,
    change: ResidentCheckWatchChange,
  ): Promise<TtscBuildResult> {
    let generation = this.generation;
    await this.retirement;
    this.assertOpen(generation);
    if (change.reload === true)
      generation = await this.resetForRun("watch-reload");

    // A workspace handoff can retire this cycle just before a one-shot
    // fallback. Bind the cycle's own options to its post-reload generation.
    options.edges = {
      ...this.edges,
      spawn: (...command) => {
        this.assertOpen(generation);
        // Nobody can ask it afterwards which texts it read.
        this.readers = undefined;
        return (this.edges?.spawn ?? spawnNative)(...command);
      },
    };

    const timing = BuildTiming.createBuildTiming(options);
    const projectFree = BuildExecution.runProjectFreeTerminalFlag(options);
    if (projectFree !== null) {
      await this.resetForRun("terminal-flag");
      return BuildTiming.appendTimingOutput(projectFree, timing);
    }

    let execution = this.execution;
    const reusedExecution = execution !== undefined;
    let buildOptions: RunBuildOptions;
    if (execution === undefined) {
      const setupStartedAt = process.hrtime.bigint();
      const inputs = new CompilerInputs(this.edges?.stamp, this.edges?.digest);
      this.compilerInputs = inputs;
      execution = await BuildExecution.resolveExecutionContextAsync({
        ...options,
        onCompilerInput: inputs.record,
      });
      this.assertOpen(generation);
      const prepared = await BuildExecution.prepareBuildExecutionAsync(
        options,
        timing,
        execution,
        setupStartedAt,
      );
      this.assertOpen(generation);
      buildOptions = prepared.buildOptions;
      if (prepared.result !== undefined) {
        await this.resetForRun("preparation-result");
        return BuildTiming.appendTimingOutput(prepared.result, timing);
      }
      this.projectInputs = prepared.projectInputs;
      this.execution = execution;
      this.redirected = SourceImports.redirects(execution.compilerSelection);
      for (const plugin of execution.nativePlugins)
        this.binaries.add(plugin.binary);
      // Later than this turn, so that this process reads the compiler while it
      // waits for the first answer. The compiler can start before that.
      const { binary } = execution.tsgo;
      this.cancelCompilerRead?.();
      this.compilerRead = new Promise((resolve) => {
        const immediate = setImmediate(() => {
          this.cancelCompilerRead = undefined;
          if (!this.closed && this.generation === generation)
            inputs.readContent(binary);
          resolve();
        });
        this.cancelCompilerRead = () => {
          clearImmediate(immediate);
          this.cancelCompilerRead = undefined;
          resolve();
        };
      });
    } else {
      // A package manager may have installed another compiler, which neither
      // the hosts nor the plugins built for this one can stand for.
      if (!this.compilerStands(options, execution)) {
        await this.resetForRun("replaced-compiler");
        return this.runCycle(options, {});
      }
      // The session keeps running the plugin binaries it resolved without
      // resolving them again, so it records each cycle's use in their cache
      // entries, and a binary the cache removed anyway sends the session back
      // through resolution, which builds it again, rather than failing a
      // sidecar respawn.
      for (const binary of this.binaries)
        if (!fs.existsSync(binary)) {
          await this.resetForRun("missing-plugin-binary");
          return this.runCycle(options, {});
        }
      for (const binary of this.binaries) touchPluginCacheEntryInUse(binary);
      buildOptions = BuildExecution.applyProjectNoEmit(options, execution);
    }
    const root = this.root;
    if (
      root !== undefined &&
      reusedExecution &&
      rootResultStands({
        change,
        emits: buildOptions.emit !== false,
        generation,
        root,
      })
    ) {
      this.replayed = true;
      const withWorkspace = await BuildExecution.completeWorkspaceChecksAsync(
        root.result,
        root.checked,
        buildOptions,
        execution.tsconfig,
        execution.projectRoot,
      );
      this.assertOpen(generation);
      return BuildTiming.appendTimingOutput(withWorkspace, timing);
    }
    this.root = undefined;
    this.lookupHosts = [];
    if (
      reusedExecution &&
      shouldRefreshProjectInputTopology({
        plugins: execution.nativePlugins,
        hasSnapshot: this.projectInputs !== undefined,
        change,
      })
    ) {
      const topologyChanged = await this.refreshProjectInputTopology(
        options,
        execution,
      );
      this.assertOpen(generation);
      if (topologyChanged) {
        await this.resetForRun("project-input-topology");
        return this.runCycle(options, {});
      }
    }
    // What the plugins were asked before this loaded no Program.
    this.readers = new Set();

    // Only an uncounted failure or an omitted report needs to check whether
    // an edit could have added a file after the old list's end.
    const { projectRoot, tsconfig } = execution;
    let normalized: ResidentCheckRequest | undefined;
    const request = () =>
      (normalized ??= residentCheckRequest(change, projectRoot));
    if (this.lastProgramFile.files && change.changed?.length)
      this.lastProgramFile.mayJoin = (files) =>
        new JoiningSourceScan().joins(request(), files, this.redirected);

    if (!residentCheckExecutionIsCompatible(buildOptions)) {
      return BuildTiming.appendTimingOutput(
        BuildExecution.runPreparedBuild(options, timing, execution, {
          ...buildOptions,
          watchWriteIfChanged: true,
        }),
        timing,
      );
    }

    const buildInfoFile = (name: WatchBuildInfo.Name) => {
      this.assertOpen(generation);
      return this.buildInfo.file(
        projectRoot,
        [
          path.dirname(tsconfig),
          ...systemTempOutsideProject.invocationRoot(
            options.cwd ?? process.cwd(),
          ),
        ],
        name,
      );
    };
    // A cycle whose checks fail asks the compiler nothing, and its host still
    // has to hear of the changes. A host that starts later loads the disk.
    if (this.compilerHostKey !== undefined)
      bufferResidentCheckEntryRequests(
        this.pendingChanges,
        [{ entryIndex: COMPILER_HOST_ENTRY, key: this.compilerHostKey }],
        request(),
      );
    const residentCompile: RunBuildOptions["residentCompile"] = (
      command,
      selected,
    ) =>
      this.runResidentCompile(
        command,
        selected,
        generation,
        buildOptions.emit !== false,
      );

    // An existing writer also misses the edits of analysis-only cycles.
    if (buildOptions.emit !== false || this.emitHostKey !== undefined)
      bufferResidentCheckEntryRequests(
        this.pendingChanges,
        [{ entryIndex: EMIT_HOST_ENTRY, key: "emit" }],
        request(),
      );
    if (buildOptions.emit !== false) {
      if (execution.compilerSelection.inspectionError !== undefined) {
        return BuildTiming.appendTimingOutput(
          BuildExecution.runPreparedBuild(options, timing, execution, {
            ...buildOptions,
            watchWriteIfChanged: true,
          }),
          timing,
        );
      }
      const compilers = execution.nativePlugins.filter(
        (plugin) => plugin.stage === "transform",
      );
      const checked = await this.runCheckPlugins(
        buildOptions,
        execution,
        timing,
        request,
        generation,
        undefined,
      );
      this.assertOpen(generation);
      let analyzed = checked;
      if (checked.status !== 0) {
        if (
          residentCheckNeedsRecovery(
            checked.status,
            checked.typeScriptDiagnosticsReported,
          )
        ) {
          if (process.env.TTSC_WATCH_DEBUG_INPUTS)
            process.stdout.write(`[ttsc:debug] recovery check\n`);
          analyzed =
            BuildExecution.appendTypeScriptDiagnosticsAfterPluginFailure(
              checked,
              buildOptions,
              execution,
            );
        }
        this.root = { checked, emitted: false, generation, result: analyzed };
        const withWorkspace = await BuildExecution.completeWorkspaceChecksAsync(
          analyzed,
          checked,
          buildOptions,
          execution.tsconfig,
          execution.projectRoot,
        );
        this.assertOpen(generation);
        return BuildTiming.appendTimingOutput(withWorkspace, timing);
      }
      const own = { checked, emitted: false, generation, result: checked };
      this.root = own;
      const withWorkspace = await BuildExecution.completeWorkspaceChecksAsync(
        checked,
        checked,
        buildOptions,
        execution.tsconfig,
        execution.projectRoot,
      );
      this.assertOpen(generation);
      if (withWorkspace.status !== 0)
        return BuildTiming.appendTimingOutput(withWorkspace, timing);

      // Neither the host nor a private incremental file describes outputs
      // rewritten by a transform or an independent full emit (#3533).
      const retireCompilerState = (): Promise<void> | undefined => {
        this.assertOpen(generation);
        this.buildInfo.discard("emit.tsbuildinfo");
        if (this.compilerHostKey !== undefined)
          return this.retireHost(this.compilerHostKey, generation);
        return undefined;
      };
      if (compilers.length !== 0) {
        const retiring = retireCompilerState();
        if (retiring) await retiring;
      }
      let scanned = false;
      let finished = false;
      const pending = this.pendingChanges.get(EMIT_HOST_ENTRY);
      let emitted: TtscBuildResult;
      try {
        emitted = await WatchInputPublication.runAsync(
          BuildExecution.runPreparedEmitSteps(
            {
              ...buildOptions,
              watchWriteIfChanged: true,
              watchBuildInfoFile: () => buildInfoFile("emit.tsbuildinfo"),
              retireCompilerState,
              retireTransformHost: () =>
                this.emitHostKey === undefined
                  ? undefined
                  : this.retireHost(this.emitHostKey, generation),
              residentCompile,
              editedFiles:
                pending?.complete === true && pending.invalidate !== true
                  ? pending.changed
                  : undefined,
              sourcesMayJoin: (files) => {
                scanned = true;
                return this.joining.joins(
                  this.pendingChanges.get(EMIT_HOST_ENTRY),
                  files,
                  this.redirected,
                );
              },
              residentBuild: (selected, context) =>
                this.runResidentBuild(selected, context, timing, generation),
              residentPlanFile: buildInfoFile,
            },
            execution,
            withWorkspace,
            compilers,
            timing,
          ),
        );
        finished = true;
      } finally {
        // Imports compared across changes nobody scanned could hide one that
        // came back (samchon/ttsc#2848).
        if (!scanned || !finished) this.joining.forget();
      }
      this.assertOpen(generation);
      if (this.emitHostKey === undefined)
        this.pendingChanges.delete(EMIT_HOST_ENTRY);
      own.emitted = emitted.status === 0;
      // The emit, not the check before it, reported the root's Program; a
      // replay answers the watch with it instead of a listing.
      if (emitted.programFiles !== undefined)
        own.result = { ...checked, programFiles: emitted.programFiles };
      return BuildTiming.appendTimingOutput(emitted, timing);
    }

    const sharedCheck = BuildExecution.planSharedNativeCheck(
      buildOptions,
      execution,
    );
    const transformHost =
      sharedCheck === undefined
        ? planTransformHost(buildOptions, execution)
        : undefined;
    const checked =
      sharedCheck === undefined
        ? await this.runCheckPlugins(
            buildOptions,
            execution,
            timing,
            request,
            generation,
            transformHost,
          )
        : await this.runSharedCheck(
            sharedCheck,
            execution,
            timing,
            request,
            generation,
          );
    this.assertOpen(generation);
    let result: TtscBuildResult;
    const transformed =
      checked.status === 0 && transformHost !== undefined
        ? await this.runTransformHosts(
            buildOptions,
            execution,
            checked,
            timing,
            transformHost,
            generation,
          )
        : undefined;
    this.assertOpen(generation);
    if (
      checked.status !== 0 &&
      !residentCheckNeedsRecovery(
        checked.status,
        checked.typeScriptDiagnosticsReported,
      )
    ) {
      // The failing resident host acknowledged its loaded Program's complete
      // report, so a recovery check would only re-derive it (#1869).
      result = checked;
    } else if (
      residentCheckNeedsRecovery(
        checked.status,
        checked.typeScriptDiagnosticsReported,
      )
    ) {
      if (process.env.TTSC_WATCH_DEBUG_INPUTS)
        process.stdout.write(`[ttsc:debug] recovery check\n`);
      result = BuildExecution.appendTypeScriptDiagnosticsAfterPluginFailure(
        checked,
        buildOptions,
        execution,
      );
    } else if (transformed !== undefined) {
      // The transform host's `check` follows the check hosts, as in a one-shot
      // build; only a resident-capable host keeps its Program.
      result = transformed;
    } else if (
      sharedCheck !== undefined ||
      BuildExecution.checkPluginsReportTypeScriptDiagnostics(
        execution.nativePlugins,
      )
    ) {
      result = checked;
    } else {
      const typechecked =
        (await BuildExecution.residentWatchTypeCheck(execution, {
          ...buildOptions,
          residentCompile,
        })) ??
        BuildExecution.runWatchTypeCheck(execution, buildOptions, () =>
          buildInfoFile("check.tsbuildinfo"),
        );
      this.assertOpen(generation);
      result = appendBuildOutput(checked, typechecked);
    }
    this.root = { checked, emitted: false, generation, result };
    // Delegated workspace projects follow the consumer's report, as in a
    // one-shot check, including after a consumer failure.
    result = await BuildExecution.completeWorkspaceChecksAsync(
      result,
      checked,
      buildOptions,
      execution.tsconfig,
      execution.projectRoot,
    );
    this.assertOpen(generation);
    return BuildTiming.appendTimingOutput(result, timing);
  }

  /**
   * Request termination of every retained sidecar and discard session state.
   * This initiates retirement synchronously; a later run awaits actual child
   * close before selecting a fresh session. Use close for terminal, awaitable
   * release. Child termination and queued-request rejection belong to the
   * process owner.
   *
   * @evidence contracts/common.md#principled-implementation Reset visits each owned process before clearing its map and discards pending changes, dependency snapshot and selected execution together.
   * @evidence contracts/common.md#clear-and-simple-design Disposal uses the same reset boundary as topology transitions, keeping resource and cached-selection release in one place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Release calls the supported child disposal API rather than replacing process methods or marking still-owned resources as successful check results.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes synchronous initiation, joined reuse and terminal close.
   * @evidence contracts/portability.md#os-neutral-implementation Platform-specific child termination is delegated to ResidentCheckProcess; this coordinator does not assume a POSIX signal guarantees process-tree exit on every OS.
   * @evidence contracts/performance.md#efficient-algorithms Reset deduplicates active and retiring children, traverses that population and collects previous/current promise outcomes; delegated disposal can reject queued child requests. Maps clear without a separate path-by-path pending-request scan, while debug serialization and callbacks add their own costs.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Disposal invalidates shared execution ownership rather than establishing reusable computation.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every retained process receives retirement before map ownership is cleared; known failed exits can be replaced only after actual close, while unknown joins reject. Buffers and selected state release immediately and the generation rejects late work.
   */
  public dispose(): void {
    if (this.closed) return;
    void this.reset("dispose");
    this.buildInfo.release();
  }

  /**
   * Terminally close this session and await every retained or retiring child.
   * Unlike dispose, later runs are rejected and cannot start a fallback.
   *
   * @evidence contracts/common.md#principled-implementation Terminal admission closes before owned processes are retired, and completion awaits their actual child-close outcomes.
   * @evidence contracts/common.md#clear-and-simple-design The same reset boundary owns reusable disposal and terminal closure, with a separate admission flag for their different public contracts.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Closing forbids subsequent process acquisition or fallback and retains failed or unknown retirement as rejection.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes terminal closure from the compatible reusable dispose operation.
   * @evidence contracts/portability.md#os-neutral-implementation Native EOF and close validation belong to each process owner; the session joins outcomes without assuming POSIX signal behavior on Windows.
   * @evidence contracts/performance.md#efficient-algorithms Terminal reset deduplicates active and retiring children and observes their joins alongside the previous retirement promise. Outcome/failure collection and delegated queued-request disposal contribute work; unknown joins can reject at the child owner's event-loop deadline rather than becoming successful closes.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated terminal closes share the retirement promise, while subsequent computation is forbidden by terminal admission.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Closing releases maps and selected state immediately but retains join promises until every actual child outcome settles; failed or unknown ownership remains rejection.
   */
  public close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      void this.reset("close");
      this.buildInfo.release();
    }
    return this.retirement;
  }

  /**
   * Ask the resident host whether paths outside its Program could move the
   * Program's files, so a watch needs no listing to learn it (#2145).
   *
   * The question takes its place behind a check the host is serving. Without a
   * host that declares `residentCheckCandidates` and holds this project's
   * Program, or after its transport failed, nobody knows; the next cycle then
   * retires and replaces the host.
   *
   * @param paths Absolute paths that appeared, left or changed.
   * @evidence contracts/common.md#principled-implementation Only the host whose reply reported this project's Program answers, and every missing or failed answer is `unknown`.
   * @evidence contracts/common.md#clear-and-simple-design One retained host and one request; the host owns the decision.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No answer is guessed from names or extensions.
   * @evidence contracts/common.md#meaningful-documentation Prose states ordering, the unknown cases and who repairs a failed transport.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths cross unchanged; the host owns case policy.
   * @evidence contracts/performance.md#efficient-algorithms One request carries the whole batch.
   * @evidence contracts/performance.md#reuse-equivalent-work The loaded Program's own lookups answer in place of another Program load.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The session owns the host already; reset drops this reference with the others.
   */
  public async membership(
    paths: readonly string[],
  ): Promise<WatchMembershipAnswer> {
    try {
      const reply = await this.membershipHost?.request({ candidates: paths });
      return reply?.membership ?? "unknown";
    } catch {
      return "unknown";
    }
  }

  /**
   * Ask a host that answered the last cycle where the compiler looks for the
   * imports its Program could not resolve, so the watch starts no compiler to
   * load the same Program beside it (samchon/ttsc#2895).
   *
   * The latest host is asked first, and an earlier one when that holds no
   * Program or its transport failed; the next cycle then retires and replaces
   * it. Each question takes its place behind what its host is serving.
   * Undefined when none can tell. That is so after a cycle in which only
   * processes that ended read the sources: a host of an earlier cycle has yet
   * to hear of the changes.
   *
   * @evidence contracts/common.md#principled-implementation Only a host that answered the last cycle holds the Program that left the imports unresolved.
   * @evidence contracts/common.md#clear-and-simple-design The retained hosts are asked in turn until one tells; the host owns the resolution.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing or failed answer is told as none, never as nothing unresolved.
   * @evidence contracts/common.md#meaningful-documentation Prose states which hosts answer, the order and the unknown cases.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The answer's paths pass through unchanged.
   * @evidence contracts/performance.md#efficient-algorithms One request, and another only after a host that could not tell.
   * @evidence contracts/performance.md#reuse-equivalent-work The loaded Program answers in place of another Program load.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The session owns the hosts already; a host's end, every cycle and reset drop these references.
   */
  public async unresolvedLookups(): Promise<ResidentCheckLookups | undefined> {
    for (const host of [...this.lookupHosts].reverse()) {
      const told = await host.request({ lookups: true }).then(
        ({ lookups }) => lookups,
        () => undefined,
      );
      if (told !== undefined) return told;
    }
    return undefined;
  }

  /**
   * Tell whether the last cycle read a source as the disk holds it now, so a
   * build that read a text which stood only for a moment is found
   * (samchon/ttsc#2881).
   *
   * - `moved`: a host holds another text of it, or resolves otherwise over it.
   * - `same`: every reader of the cycle is a host that compared it and found no
   *   difference.
   * - `unknown`: some reader cannot tell. A process that ran once is gone, and so
   *   is a host that ended; another keeps no Program or cannot compare, or its
   *   transport failed.
   *
   * A running cycle ends first, since only then it is known who read. Each
   * question takes its place behind what its host is serving. A host that has
   * yet to hear of a change of `file` reads it then and is not asked, or a
   * failing check before it would let every build request the next one.
   *
   * @param file An absolute path of a source, not of a config, which this
   *   process reads on its own.
   * @evidence contracts/common.md#principled-implementation The hosts wrote the outputs and reports from the texts they hold, so their own comparison decides, and only a cycle all of whose readers compared is proved.
   * @evidence contracts/common.md#clear-and-simple-design The retained processes are filtered by what they answer and asked one question each; one set names the cycle's readers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Silence, failure and a missing reader have their own answer and pass neither for a difference nor for a proof.
   * @evidence contracts/common.md#meaningful-documentation Prose states each answer, the order and the host that is left out.
   * @evidence contracts/portability.md#os-neutral-implementation The native path crosses unchanged; each host owns case policy.
   * @evidence contracts/performance.md#efficient-algorithms One request per host, of which a watch has at most a few, and one file read in each.
   * @evidence contracts/performance.md#reuse-equivalent-work The held Programs answer without a load or a check.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The weak record of who answers keeps no process alive, and the next cycle, a host's end and a reset drop the readers.
   */
  public async judgeRewrite(file: string): Promise<WatchMembershipAnswer> {
    let cycle: Promise<void>;
    do {
      cycle = this.cycle;
      await cycle;
    } while (cycle !== this.cycle);
    const readers = this.readers;
    const asked = [...this.processes.values()].filter((host) => {
      const entry = this.textHosts.get(host);
      if (entry === undefined) return false;
      const next = this.pendingChanges.get(entry);
      return (
        next?.invalidate !== true && next?.changed?.includes(file) !== true
      );
    });
    const answers = new Map(
      await Promise.all(
        asked.map(async (host) => {
          const answer = await host.request({ candidates: [file] }).then(
            ({ membership }) => membership,
            () => undefined,
          );
          return [host, answer] as const;
        }),
      ),
    );
    if ([...answers.values()].includes("moved")) return "moved";
    return readers !== undefined &&
      [...readers].every((host) => answers.get(host) === "same")
      ? "same"
      : "unknown";
  }

  /**
   * Whether a new selection would find the compiler `execution` holds: the same
   * package and the same executable. Only a moved input makes it select again,
   * and one that moved without changing the compiler keeps every host. An
   * edited manifest of the project is one, and an executable that a package
   * manager linked into another project is another. The new record is held, so
   * the next cycle finds nothing moved. A compiler that cannot be selected any
   * more is not that one, and the next selection says why.
   */
  private compilerStands(
    options: RunBuildOptions,
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
  ): boolean {
    const held = this.compilerInputs;
    if (held.unchanged()) return true;
    const inputs = new CompilerInputs(this.edges?.stamp, this.edges?.digest);
    try {
      const tsgo = BuildExecution.selectCompiler(
        { ...options, onCompilerInput: inputs.record },
        execution.projectRoot,
      );
      this.compilerInputs = inputs;
      return (
        JSON.stringify(tsgo) === JSON.stringify(execution.tsgo) &&
        inputs.holdsSame(held, tsgo.binary)
      );
    } catch {
      return false;
    }
  }

  private assertOpen(generation: number): void {
    if (this.closed)
      throw new Error("ttsc: resident check watch session closed");
    if (generation !== this.generation)
      throw new Error("ttsc: resident check watch cycle retired");
  }

  private async resetForRun(reason: string): Promise<number> {
    const retirement = this.reset(reason);
    const generation = this.generation;
    await retirement;
    this.assertOpen(generation);
    return generation;
  }

  /** Release selection immediately and join its children before replacement. */
  private reset(reason: string): Promise<void> {
    ++this.generation;
    this.cancelCompilerRead?.();
    if (process.env.TTSC_WATCH_DEBUG_INPUTS) {
      process.stdout.write(
        `[ttsc:debug] resident reset ${JSON.stringify({
          reason,
          selectedExecution: this.execution !== undefined,
          processes: this.processes.size,
        })}\n`,
      );
    }
    const previous = this.retirement;
    const children = new Set([
      ...this.processes.values(),
      ...this.retiringProcesses,
    ]);
    const retiring = [...children].map((child) => {
      const joined = this.trackRetirement(child);
      return this.closed ? child.close() : joined;
    });
    this.retirement = settleAll(
      [previous, ...retiring],
      "ttsc: resident check retirement failed",
    );
    void this.retirement.catch(() => {});
    this.processes.clear();
    this.membershipHost = undefined;
    this.lookupHosts = [];
    this.readers = undefined;
    this.pendingChanges.clear();
    CompilerProgramFiles.remember(this.lastProgramFile, []);
    this.joining.forget();
    this.emitHostKey = undefined;
    this.compilerHostKey = undefined;
    this.compilerHostServes = true;
    this.execution = undefined;
    this.redirected = undefined;
    this.binaries.clear();
    this.root = undefined;
    this.entrySources = [];
    this.workspaceSources = [];
    this.entryWorkspace = undefined;
    this.projectInputs = undefined;
    this.workspaceInputFiles = [];
    return this.retirement;
  }

  private trackRetirement(
    child: ResidentCheckProcessPool.Process,
  ): Promise<void> {
    this.retiringProcesses.add(child);
    this.lookupHosts = this.lookupHosts.filter((host) => host !== child);
    if (this.readers?.has(child) === true) this.readers = undefined;
    child.dispose();
    const joined = child.waitForExit();
    void joined.then(
      () => this.retiringProcesses.delete(child),
      () => {}, // Unknown ownership stays retained and prevents replacement.
    );
    return joined;
  }

  /**
   * Refresh normalized Program topology while always publishing declared alias
   * updates to the watcher, even when physical dependency identity is
   * unchanged. Await registration before checks reuse the selected execution.
   */
  private async refreshProjectInputTopology(
    options: RunBuildOptions,
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
  ): Promise<boolean> {
    const publish = options.onProjectInputs;
    if (publish === undefined) return false;
    const generation = this.generation;
    let next: ITtscProjectInputSnapshot;
    try {
      next = await WatchInputPublication.runAsync(
        BuildExecution.discoverNativeProjectInputs(
          {
            ...options,
            onProjectInputs: (snapshot) =>
              publish(
                withWorkspaceInputFiles(snapshot, this.workspaceInputFiles),
              ),
          },
          execution,
        ),
      );
    } catch (error) {
      // The watcher may now hold only repair paths. A source-only edit must
      // discover the full set again before any host can reuse its selection.
      if (generation === this.generation && !this.closed)
        await this.resetForRun("project-input-discovery");
      throw error;
    }
    this.assertOpen(generation);
    const changed =
      this.projectInputs !== undefined &&
      !projectInputSnapshotsEqual(this.projectInputs, next);
    this.projectInputs = next;
    return changed;
  }

  /** Watch what workspace ownership consulted this cycle beside the rules'. */
  private async publishWorkspaceInputs(
    options: RunBuildOptions,
    consulted: readonly Readonly<Record<string, string>>[],
  ): Promise<void> {
    const publishProjectInputs = options.onProjectInputs;
    const projectInputs = this.projectInputs;
    if (publishProjectInputs === undefined || projectInputs === undefined)
      return;
    const generation = this.generation;
    this.workspaceInputFiles = await publishConsultedWorkspaceInputs(
      this.workspaceInputFiles,
      consulted,
      this.lateWorkspaceLoads,
      async (files) => {
        await publishProjectInputs(
          withWorkspaceInputFiles(projectInputs, files),
        );
        this.assertOpen(generation);
      },
      options.onStaleWatchInputs,
    );
  }

  /**
   * Each entry has one queue. Once a different command can consume it, a
   * displaced Program would miss edits even if its command came back (#3425).
   * Compare the entire plan before the first check can short-circuit it. The
   * compiler and writer each keep a separate queue across cycles.
   */
  private retireDisplacedChecks(
    generation: number,
    checks: readonly { key: string | undefined }[],
    transform: string | undefined,
  ): Promise<void[]> | undefined {
    let selected: Set<string | undefined> | undefined;
    let retiring: Promise<void>[] | undefined;
    for (const key of this.processes.keys()) {
      if (
        key === this.compilerHostKey ||
        key === this.emitHostKey ||
        key === transform ||
        key === checks[0]?.key
      )
        continue;
      if (checks.length > 1) {
        selected ??= new Set(checks.map((check) => check.key));
        if (selected.has(key)) continue;
      }
      (retiring ??= []).push(this.retireHost(key, generation));
    }
    return retiring && Promise.all(retiring);
  }

  /**
   * Deliver changes in configured order, retaining later entries' undelivered
   * requests after an earlier failure. Process sharing never shares away a
   * configured check invocation.
   */
  private async runCheckPlugins(
    options: RunBuildOptions,
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
    timing: BuildTiming.BuildTiming,
    request: () => ResidentCheckRequest,
    generation: number,
    transformHost: TransformHostPlan | undefined,
  ): Promise<TtscBuildResult> {
    let out: TtscBuildResult = {
      diagnostics: [],
      status: 0,
      stderr: "",
      stdout: "",
    };
    const tsgoArgs = TsgoArguments.createNativeCheckTsgoArgs(
      execution,
      options,
    );
    let pluginsJSON: string | undefined;
    const checks = planResidentCheckEntries(
      execution.nativePlugins,
      (plugin) =>
        NativePluginArguments.createNativeCheckArgs(
          execution,
          options,
          plugin,
          (pluginsJSON ??= NativePluginArguments.serializeNativePlugins(
            execution.nativePlugins,
          )),
        ),
      tsgoArgs,
      execution.compilerSelection.compilerArgsCwd,
    );
    const retiring = this.retireDisplacedChecks(
      generation,
      checks,
      transformHost?.key,
    );
    if (retiring) {
      await retiring;
      this.assertOpen(generation);
    }
    // Buffer the cycle for every resident plugin before running any of them.
    // An earlier plugin may fail and short-circuit diagnostics, but a later
    // sidecar must still receive every filesystem transition when it resumes.
    if (checks.some((check) => check.key !== undefined))
      bufferResidentCheckEntryRequests(this.pendingChanges, checks, request());
    if (transformHost !== undefined)
      bufferResidentCheckEntryRequests(
        this.pendingChanges,
        [{ entryIndex: TRANSFORM_HOST_ENTRY, key: transformHost.key }],
        request(),
      );

    const workspace = new WorkspaceCheckReports();
    for (const { args, entryIndex, key, plugin } of checks) {
      this.assertOpen(generation);
      // A one-shot entry reports delegated workspace projects only through the
      // observation channel a one-shot build negotiates.
      const oneShot = (
        entryTiming: BuildTiming.BuildTiming,
        label: string,
      ): TtscBuildResult => {
        const run = (extraArgs: readonly string[]) =>
          BuildExecution.runNativePluginCommand(
            plugin,
            [...args, ...extraArgs],
            options,
            execution,
            "ttsc.check",
            entryTiming,
            label,
            tsgoArgs,
          );
        return args.includes("--workspace-projects")
          ? runNativeCheckWithObservations(
              plugin,
              run,
              args[0],
              execution.projectRoot,
              [
                path.dirname(execution.tsconfig),
                ...systemTempOutsideProject.invocationRoot(
                  options.cwd ?? process.cwd(),
                ),
              ],
              true,
            )
          : run([]);
      };
      let result: TtscBuildResult;
      if (key === undefined) {
        result = oneShot(timing, `ttsc check plugin ${plugin.name} time`);
      } else {
        result = await this.requestResident({
          args,
          entryIndex,
          env: () =>
            BuildExecution.nativePluginEnv(
              options.env,
              execution,
              plugin,
              tsgoArgs,
              false,
            ),
          execution,
          generation,
          key,
          plugin,
          request: () =>
            takeResidentCheckEntryRequest(this.pendingChanges, entryIndex),
          timing,
          timingLabel: `ttsc check plugin ${plugin.name} time`,
          // A failed transport is not a request to drop the forwarded
          // compiler flags the resident host was started with.
          fallback: () => oneShot({ ...timing, enabled: false }, ""),
        });
      }
      workspace.add(result);
      out = appendBuildOutput(out, result, execution.projectRoot);
      if (result.status !== 0) break;
    }
    return workspace.finish(out, options);
  }

  /** Run both analysis stages and publish the owning Program's workspace inputs. */
  private async runSharedCheck(
    plan: NonNullable<ReturnType<typeof BuildExecution.planSharedNativeCheck>>,
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
    timing: BuildTiming.BuildTiming,
    request: () => ResidentCheckRequest,
    generation: number,
  ): Promise<TtscBuildResult> {
    const key =
      plan.host.capabilities?.residentCheck === true
        ? `shared-check\0${plan.host.binary}\0${JSON.stringify(plan.args)}\0${plan.linked}\0${plan.tsgoArgs ?? ""}\0${execution.compilerSelection.compilerArgsCwd}`
        : undefined;
    const retiring = this.retireDisplacedChecks(generation, [], key);
    if (retiring) {
      await retiring;
      this.assertOpen(generation);
    }
    if (key === undefined)
      return BuildExecution.runSharedNativeCheck(plan, execution, timing);
    const checked = await this.requestResident({
      args: plan.args,
      entryIndex: TRANSFORM_HOST_ENTRY,
      env: () =>
        BuildExecution.nativePluginEnv(
          plan.options.env,
          execution,
          plan.host,
          plan.tsgoArgs,
          false,
          plan.linked,
        ),
      execution,
      fallback: () =>
        BuildExecution.runSharedNativeCheck(plan, execution, {
          ...timing,
          enabled: false,
        }),
      generation,
      key,
      plugin: plan.host,
      request,
      timing,
      timingLabel: plan.timingLabel,
    });
    if (checked.workspaceInputs !== undefined)
      plan.options.onWorkspaceInputs?.(checked.workspaceInputs);
    publishHostInputs(plan.options, checked);
    return checked;
  }

  /**
   * Run the analysis cycle's transform hosts after successful check hosts, as
   * BuildExecution.runAnalysisTransformHosts does for a one-shot build. A
   * shared host that declares `residentCheck` answers through `check-serve` and
   * keeps its Program between cycles; any other host runs its one-shot `check`.
   * Returns undefined when the selection has no transform plugin.
   */
  private async runTransformHosts(
    options: RunBuildOptions,
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
    checked: TtscBuildResult,
    timing: BuildTiming.BuildTiming,
    plan: TransformHostPlan,
    generation: number,
  ): Promise<TtscBuildResult | undefined> {
    if (plan.key === undefined)
      return BuildExecution.runAnalysisTransformHosts(
        options,
        execution,
        checked,
        timing,
      );
    // A failed transport falls back to the one-shot phase, which already owns
    // its output order and recovery policy, so its result stands as is.
    let fallen: TtscBuildResult | undefined;
    const compiled = await this.requestResident({
      args: plan.args,
      entryIndex: TRANSFORM_HOST_ENTRY,
      env: () =>
        BuildExecution.nativePluginEnv(
          options.env,
          execution,
          plan.host,
          plan.tsgoArgs,
          false,
          plan.linked,
        ),
      execution,
      generation,
      key: plan.key,
      plugin: plan.host,
      request: () =>
        takeResidentCheckEntryRequest(
          this.pendingChanges,
          TRANSFORM_HOST_ENTRY,
        ),
      timing,
      timingLabel: plan.timingLabel,
      fallback: () =>
        (fallen = BuildExecution.runAnalysisTransformHosts(
          options,
          execution,
          checked,
          { ...timing, enabled: false },
        )!),
    });
    if (fallen !== undefined) return fallen;
    publishHostInputs(options, compiled);
    return BuildExecution.completeNativeTransform(
      checked,
      compiled,
      options,
      execution,
    );
  }

  /**
   * Emit through the shared transform host's resident `build-serve`, or return
   * undefined when the host lacks it or its transport failed, so the caller
   * runs the one-shot `build`, which writes every output again.
   *
   * The host hears every change since its last request, including those of
   * cycles whose checks failed. An emit whose plan the host refused asks a
   * second time in the same cycle, with nothing changed. When the arguments or
   * the chain select another host than the last emit's, that one ends: it would
   * hold a second Program and miss every change from here on.
   */
  private async runResidentBuild(
    options: RunBuildOptions,
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
    timing: BuildTiming.BuildTiming,
    generation: number,
  ): Promise<TtscBuildResult | undefined> {
    const plan = planTransformHost(options, execution);
    if (this.emitHostKey !== undefined && plan?.key !== this.emitHostKey)
      await this.retireHost(this.emitHostKey, generation);
    if (plan?.key === undefined) return undefined;
    return this.requestResident({
      args: plan.args,
      entryIndex: EMIT_HOST_ENTRY,
      env: () => {
        const env = BuildExecution.nativePluginEnv(
          options.env,
          execution,
          plan.host,
          plan.tsgoArgs,
          false,
          plan.linked,
        );
        if (options.watchWriteIfChanged === true)
          SidecarEnvironment.write(env, "TTSC_WATCH_WRITE_IF_CHANGED", "1");
        return env;
      },
      execution,
      generation,
      key: plan.key,
      plugin: plan.host,
      request: () =>
        this.pendingChanges.has(EMIT_HOST_ENTRY)
          ? takeResidentCheckEntryRequest(this.pendingChanges, EMIT_HOST_ENTRY)
          : {},
      timing,
      timingLabel: plan.timingLabel,
      fallback: () => undefined,
    });
  }

  /**
   * Answer one run of the installed compiler from a host that keeps its Program
   * (samchon/ttsc#2601), or return undefined when the compiler itself must
   * run.
   *
   * The host is the program that `resolveCompileHost` finds, which holds the
   * same compiler source. It compares the commit it was built from with the one
   * the installed package declares, so a compiler without a declared commit, as
   * every custom one is, is not asked about. A host that declined, or that
   * ended before its first answer, would do so again, so no other one starts
   * before the next reset. One that ended later is replaced in the next cycle.
   */
  private async runResidentCompile(
    command: Parameters<NonNullable<RunBuildOptions["residentCompile"]>>[0],
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
    generation: number,
    emits: boolean,
  ): Promise<ResidentCheckResult | undefined> {
    const { binary, gitHead, version } = execution.tsgo;
    if (!this.compilerHostServes || gitHead === undefined) return undefined;
    const key = `compile\0${JSON.stringify(command.args)}\0${command.cwd}`;
    if (this.compilerHostKey !== undefined && key !== this.compilerHostKey)
      await this.retireHost(this.compilerHostKey, generation);
    this.assertOpen(generation);
    let host = this.processes.get(key);
    const first = host === undefined;
    if (host === undefined) {
      const program = resolveCompileHost({ env: command.env });
      if (program === undefined) return undefined;
      // Even a refusal can follow a write (#2765). A check writes no outputs.
      // A fallback always retires this host before taking over the outputs.
      if (emits) this.buildInfo.discard("emit.tsbuildinfo");
      const options = {
        args: [binary, version, gitHead, ...command.args],
        binary: program,
        cwd: command.cwd,
        env: command.env,
        programFilesUnchanged: true,
      };
      host = this.startDedicated(options);
      this.processes.set(key, host);
      this.compilerHostKey = key;
    }
    let reply: ResidentCheckResult;
    try {
      reply = await host.request(
        this.pendingChanges.has(COMPILER_HOST_ENTRY)
          ? takeResidentCheckEntryRequest(
              this.pendingChanges,
              COMPILER_HOST_ENTRY,
            )
          : {},
      );
    } catch {
      this.assertOpen(generation);
      if (process.env.TTSC_WATCH_DEBUG_INPUTS)
        process.stdout.write(
          `[ttsc:debug] resident transport failed ${JSON.stringify({
            entryIndex: COMPILER_HOST_ENTRY,
          })}\n`,
        );
      this.compilerHostServes = !first;
      await this.retireHost(key, generation);
      return undefined;
    }
    this.assertOpen(generation);
    const withdrawn = this.withdrawn(reply);
    if (process.env.TTSC_WATCH_DEBUG_INPUTS)
      process.stdout.write(
        `[ttsc:debug] resident reply ${JSON.stringify({
          compiler: version,
          declined: reply.declined === true,
          tsconfig: execution.tsconfig,
          ...reply.telemetry,
        })}\n`,
      );
    if (reply.declined === true) {
      this.compilerHostServes = false;
      await this.retireHost(key, generation);
      return undefined;
    }
    this.readers?.add(host);
    if (reply.answersCandidates === true)
      this.textHosts.set(host, COMPILER_HOST_ENTRY);
    if (reply.answersLookups === true) this.tellsLookups(host);
    return withdrawn ? { ...reply, programFiles: [] } : reply;
  }

  /** A refusal can withdraw the old proof before its own fallback runs. */
  private withdrawn(reply: ResidentCheckResult): boolean {
    if (!reply.programFilesWithdrawn && reply.programFiles?.length !== 0)
      return false;
    this.filesWithdrawn = true;
    CompilerProgramFiles.remember(this.lastProgramFile, []);
    return true;
  }

  /** Take the host that answered last as the first to ask for its lookups. */
  private tellsLookups(host: ResidentCheckProcessPool.Process): void {
    this.lookupHosts = [
      ...this.lookupHosts.filter((earlier) => earlier !== host),
      host,
    ];
  }

  /** Start a process only this session uses, by way of the pool if it has one. */
  private startDedicated(
    options: ResidentCheckProcessOptions,
  ): ResidentCheckProcessPool.Process {
    return (
      this.edges?.resident?.(options) ??
      this.pool?.start(options) ??
      new ResidentCheckProcess(options)
    );
  }

  /**
   * A replacement or fallback must wait for the former writer's exit (#3423).
   * Keep a rejected join on the session so later cycles cannot bypass it.
   */
  private async retireHost(key: string, generation: number): Promise<void> {
    this.assertOpen(generation);
    const host = this.processes.get(key);
    if (this.compilerHostKey === key) {
      this.compilerHostKey = undefined;
      this.pendingChanges.delete(COMPILER_HOST_ENTRY);
    }
    if (this.emitHostKey === key) this.emitHostKey = undefined;
    if (host === undefined) return;
    this.processes.delete(key);
    if (this.membershipHost === host) this.membershipHost = undefined;
    const previousRetirement = this.retirement;
    this.retirement = settleAll([
      previousRetirement,
      this.trackRetirement(host),
    ]);
    void this.retirement.catch(() => {});
    await this.retirement;
    this.assertOpen(generation);
  }

  /**
   * Deliver one entry's request to its resident host, starting the host on
   * first use. A failed transport retires the host, waits for its actual close
   * and runs the entry's one-shot fallback for this cycle; the next cycle gets
   * one clean respawn attempt. A fallback that answers undefined leaves the
   * work, and its timing, to the caller.
   */
  private async requestResident<
    Fallback extends TtscBuildResult | undefined,
  >(props: {
    args: readonly string[];
    entryIndex: number;
    env: () => NodeJS.ProcessEnv;
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>;
    fallback: () => Fallback;
    generation: number;
    key: string;
    plugin: ITtscLoadedNativePlugin;
    request: () => ResidentCheckRequest;
    timing: BuildTiming.BuildTiming;
    timingLabel: string;
  }): Promise<TtscBuildResult | Fallback> {
    this.assertOpen(props.generation);
    const { execution, key, plugin } = props;
    if (props.entryIndex === EMIT_HOST_ENTRY) this.emitHostKey = key;
    const verb = props.args[0] === "build" ? "build-serve" : "check-serve";
    const startedAt = process.hrtime.bigint();
    let resident = this.processes.get(key);
    if (resident === undefined) {
      const env = props.env();
      const options = {
        args: [verb, ...props.args.slice(1)],
        binary: plugin.binary,
        cwd: execution.projectRoot,
        env,
      };
      resident =
        (verb === "check-serve" &&
        plugin.capabilities?.residentCheckProjects === true
          ? this.pool?.acquire(
              ResidentCheckProcessPool.key(
                plugin.binary,
                plugin.name,
                env,
                execution.identities,
              ),
              options,
              props.args.slice(1),
            )
          : undefined) ?? this.startDedicated(options);
      this.processes.set(key, resident);
    }
    let result: TtscBuildResult | Fallback;
    try {
      const reply = await resident.request(props.request());
      // A reply queued before retirement cannot republish its host (#3423).
      this.assertOpen(props.generation);
      const withdrawn = this.withdrawn(reply);
      if (withdrawn && this.membershipHost === resident)
        this.membershipHost = undefined;
      this.readers?.add(resident);
      if (
        reply.answersCandidates === true ||
        (verb === "check-serve" &&
          plugin.capabilities?.residentCheckCandidates === true)
      )
        this.textHosts.set(resident, props.entryIndex);
      if (reply.answersLookups === true) this.tellsLookups(resident);
      if (
        verb === "check-serve" &&
        plugin.capabilities?.residentCheckCandidates === true &&
        !withdrawn &&
        reply.programFiles !== undefined
      )
        this.membershipHost = resident;
      if (process.env.TTSC_WATCH_DEBUG_INPUTS) {
        process.stdout.write(
          `[ttsc:debug] resident reply ${JSON.stringify({
            plugin: plugin.name,
            // A shared process answers several projects under one pid.
            tsconfig: execution.tsconfig,
            ...reply.telemetry,
          })}\n`,
        );
      }
      const report: Pick<TtscBuildResult, "programFiles"> = withdrawn
        ? verb === "build-serve"
          ? { programFiles: [] }
          : {}
        : residentProgramFiles(reply.programFiles, execution);
      // A host that named an unavailable bundled library supplied a new
      // report that cannot prove the installed compiler's membership.
      if (reply.programFiles !== undefined)
        CompilerProgramFiles.remember(
          this.lastProgramFile,
          report.programFiles ?? [],
        );
      result = normalizeBuildOutput(
        {
          // The resident Program is this cycle's root-project Program, so its
          // reported files answer the topology's membership.
          ...report,
          ...(reply.typeScriptDiagnosticsReported === true
            ? { typeScriptDiagnosticsReported: true as const }
            : {}),
          ...(reply.workspaceConfigs === undefined
            ? {}
            : {
                workspaceConfigs: reply.workspaceConfigs,
                workspaceOwner: reply.workspaceOwner,
              }),
          ...(reply.workspaceInputs === undefined
            ? {}
            : { workspaceInputs: reply.workspaceInputs }),
          ...(reply.hostInputs === undefined
            ? {}
            : {
                hostInputs: reply.hostInputs,
                hostInputHashes: reply.hostInputHashes,
              }),
          status: reply.status,
          stderr: reply.stderr,
          stdout: reply.stdout,
        },
        execution.projectRoot,
      );
    } catch {
      this.assertOpen(props.generation);
      if (process.env.TTSC_WATCH_DEBUG_INPUTS) {
        process.stdout.write(
          `[ttsc:debug] resident transport failed ${JSON.stringify({
            entryIndex: props.entryIndex,
            plugin: plugin.name,
          })}\n`,
        );
      }
      await this.retireHost(key, props.generation);
      // The one-shot fallback observes the complete current filesystem, and a
      // later sidecar starts cold, so neither needs old deltas. A
      // capability-aware host may still disappear or violate framing; the
      // established one-shot command keeps this cycle correct.
      result = props.fallback();
    }
    if (result !== undefined)
      BuildTiming.recordTiming(props.timing, props.timingLabel, startedAt);
    return result;
  }
}

/** Pending-change slot of the shared transform host, beside check entries. */
const TRANSFORM_HOST_ENTRY = -1;

/** Pending-change slot of the emitting transform host. */
const EMIT_HOST_ENTRY = -2;

/** Pending-change slot of the host that stands for the installed compiler. */
const COMPILER_HOST_ENTRY = -3;

/** How a cycle runs its shared transform host. */
type TransformHostPlan = {
  args: string[];
  host: ITtscLoadedNativePlugin;
  linked: ReturnType<typeof NativePluginArguments.transformManifest>["linked"];
  /** Resident identity, or undefined when the host is not resident-capable. */
  key: string | undefined;
  timingLabel: string;
  tsgoArgs: string | undefined;
};

/**
 * Plan the cycle's shared transform host, or undefined without a transform
 * plugin. The argv is the one-shot command's, `check` for an analysis and
 * `build` for an emit, each with its own resident capability. The resident
 * identity includes the argv with the forwarded compiler payload and its
 * argument directory, like a check entry's.
 */
function planTransformHost(
  options: RunBuildOptions,
  execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
): TransformHostPlan | undefined {
  const compilers = execution.nativePlugins.filter(
    (plugin) => plugin.stage === "transform",
  );
  if (compilers.length === 0) return undefined;
  assertSharedHostCompatibility(compilers, "emit");
  const { host, manifest } = NativePluginArguments.transformHost(
    compilers,
    execution.nativePlugins,
    options.env,
  );
  const args = NativePluginArguments.createNativeBuildArgs(
    execution,
    options,
    compilers,
    undefined,
    manifest.argv,
    host,
  );
  const tsgoArgs = TsgoArguments.createNativeBuildTsgoArgs(execution, options);
  return {
    args,
    host,
    linked: manifest.linked,
    key:
      (options.emit === false
        ? host.capabilities?.residentCheck
        : host.capabilities?.residentBuild) === true
        ? `transform\0${host.binary}\0${JSON.stringify(args)}\0${tsgoArgs ?? ""}\0${execution.compilerSelection.compilerArgsCwd}\0${SidecarEnvironment.read(options.env, "TTSC_LINKED_TRANSFORM_PROJECTS") ?? ""}`
        : undefined,
    timingLabel: NativePluginArguments.transformHostTimingLabel(compilers),
    tsgoArgs,
  };
}

/**
 * A resident host's Program files as the selected compiler lists them
 * (`CompilerProgramFiles.fromHost`), or none when the host reported none or
 * named a bundled library the compiler lacks, so the topology lists the project
 * itself.
 */
function residentProgramFiles(
  files: readonly string[] | undefined,
  execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
): { programFiles?: readonly string[] } {
  if (files === undefined) return {};
  const programFiles = CompilerProgramFiles.fromHost(
    files,
    execution.tsgo.binary,
  );
  return programFiles === undefined ? {} : { programFiles };
}

/**
 * Compare canonical physical topology; alias watch spellings refresh
 * separately.
 */
function projectInputSnapshotsEqual(
  left: ITtscProjectInputSnapshot,
  right: ITtscProjectInputSnapshot,
): boolean {
  const leftReloadFiles = left.reloadFiles ?? [];
  const rightReloadFiles = right.reloadFiles ?? [];
  const leftReloadDirectories = left.reloadDirectories ?? [];
  const rightReloadDirectories = right.reloadDirectories ?? [];
  return (
    left.root === right.root &&
    left.files.length === right.files.length &&
    left.globs.length === right.globs.length &&
    leftReloadDirectories.length === rightReloadDirectories.length &&
    leftReloadFiles.length === rightReloadFiles.length &&
    left.files.every((value, index) => value === right.files[index]) &&
    left.globs.every((value, index) => value === right.globs[index]) &&
    leftReloadDirectories.every(
      (value, index) => value === rightReloadDirectories[index],
    ) &&
    leftReloadFiles.every(
      (value, index) => value === rightReloadFiles[index],
    ) &&
    // Both operands come from the same merger, which orders every member.
    JSON.stringify(left.reloadDirectoryEntries) ===
      JSON.stringify(right.reloadDirectoryEntries)
  );
}

/**
 * Residency serves both analysis-only and emitting watch cycles without
 * fix/format/terminal effects. Check-stage hosts always stay resident; in
 * analysis cycles a transform host runs its `check` verb (resident when
 * capable), and in emitting cycles the emit phase follows passing checks.
 */
function residentCheckExecutionIsCompatible(options: RunBuildOptions): boolean {
  return (
    options.fix !== true &&
    options.format !== true &&
    PassthroughFlags.forwardsTerminalTsgoFlag(options) === false
  );
}
