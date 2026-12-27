import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PnpmWorkspace } from "../../../internal/PnpmWorkspace";
import { createProjectTempDirectory } from "../../../internal/createProjectTempDirectory";
import { resolveNodeBinary } from "../../../internal/resolveNodeBinary";
import { systemTempOutsideProject } from "../../../internal/systemTempOutsideProject";
import { hasProjectPluginEntries } from "../../../plugin/internal/load/hasProjectPluginEntries";
import type { loadProjectPlugins } from "../../../plugin/internal/load/loadProjectPlugins";
import { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";
import type { ITtscLoadedNativePlugin } from "../../../structures/internal/ITtscLoadedNativePlugin";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import type { TtscCommonOptions } from "../../../structures/internal/TtscCommonOptions";
import type { TtscPluginSourceInputsHandler } from "../../../structures/internal/TtscSingleFileEmitOptions";
import { CompilationSnapshot } from "../CompilationSnapshot";
import { outputText } from "../outputText";
import { packagedLauncherPath } from "../packagedLauncherPath";
import { CompilerProjectSelection } from "../project/CompilerProjectSelection";
import { readProjectConfig } from "../project/readProjectConfig";
import { readEffectiveCompilerOptions } from "../readEffectiveCompilerOptions";
import { resolveBinary } from "../resolveBinary";
import { resolveTsgo } from "../resolveTsgo";
import { runNativeCheckWithObservations } from "../runNativeCheckWithObservations";
import { BATCH_ENV } from "../sharedHost/BATCH_ENV";
import { PRIVATE_CONFIG_OVERLAY_ENV } from "../sharedHost/PRIVATE_CONFIG_OVERLAY_ENV";
import { SidecarEnvironment } from "../sharedHost/SidecarEnvironment";
import { TSGO_ARGS_CWD_ENV } from "../sharedHost/TSGO_ARGS_CWD_ENV";
import { TSGO_ARGS_ENV } from "../sharedHost/TSGO_ARGS_ENV";
import { assertSharedHostCompatibility } from "../sharedHost/assertSharedHostCompatibility";
import { clearInheritedSemanticConfigPath } from "../sharedHost/clearInheritedSemanticConfigPath";
import { clearInheritedTsgoArgs } from "../sharedHost/clearInheritedTsgoArgs";
import { inheritedSidecarEnv } from "../sharedHost/inheritedSidecarEnv";
import { linkedNativeCheck } from "../sharedHost/linkedNativeCheck";
import { publishLinkedTransformPlugins } from "../sharedHost/publishLinkedTransformPlugins";
import { resolvePluginConfigDir } from "../sharedHost/resolvePluginConfigDir";
import { selectSharedHostPlugin } from "../sharedHost/selectSharedHostPlugin";
import { spawnNative } from "../spawnNative";
import { BuildTiming } from "./BuildTiming";
import { CompilerDiagnostics } from "./CompilerDiagnostics";
import { CompilerProgramFiles } from "./CompilerProgramFiles";
import { CompilerTraceObservations } from "./CompilerTraceObservations";
import { NativePluginArguments } from "./NativePluginArguments";
import { PassthroughFlags } from "./PassthroughFlags";
import { PluginFailureDiagnostics } from "./PluginFailureDiagnostics";
import type { RunBuildOptions } from "./RunBuildOptions";
import type { RuntimeIncrementalState } from "./RuntimeIncrementalState";
import { TsgoArguments } from "./TsgoArguments";
import { WatchIncrementalArgs } from "./WatchIncrementalArgs";
import { WatchInputPublication } from "./WatchInputPublication";
import { WorkspaceCheckReports } from "./WorkspaceCheckReports";
import { WorkspaceTransformPlan } from "./WorkspaceTransformPlan";
import { appendBuildOutput } from "./appendBuildOutput";
import { isAbsoluteLocalProjectInputPath } from "./isAbsoluteLocalProjectInputPath";
import { loadNativeHostPath } from "./loadNativeHostPath";
import { mergeProjectInputSnapshots } from "./mergeProjectInputSnapshots";
import { normalizeBuildOutput } from "./normalizeBuildOutput";
import { parseProjectInputSnapshot } from "./parseProjectInputSnapshot";
import { privateRuntimeRootDir } from "./privateRuntimeRootDir";
import { publishHostInputs } from "./publishHostInputs";

/**
 * The shared runBuild execution engine: resolve the project and plugins, then
 * run TypeScript-Go directly or through native plugin hosts.
 *
 * {@link runBuild} runs it once per command; {@link ResidentCheckWatchSession}
 * runs the same phases per watch cycle while keeping a check host resident. The
 * shared phases centralize plugin/flag and failed-plugin diagnostic policy.
 * Watch residency and its cycle-specific preparation remain with the watch
 * owner; sharing these operations is not a guarantee of identical invocation
 * inputs or outputs across watch and one-shot runs.
 *
 * An ordinary project needs neither runtime output recovery nor external
 * ownership probes. Both reach the bundle reader, so load each at its first use
 * and let the module loader share it across builds (#3308).
 *
 * @evidence contracts/common.md#principled-implementation Resolution, preparation and ordered execution share selected project/plugin semantics, with independent failed-plugin diagnostic recovery preserving the original failure.
 * @evidence contracts/common.md#clear-and-simple-design The grouping owns build phase policy while native argv, flag classification, diagnostic normalization and watch lifetime remain separate responsibilities.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Capability-gated host behavior and format-only/terminal lanes follow real supported differences; failure recovery supplements diagnostics without hiding a disproven setup or enabling emission.
 * @evidence contracts/common.md#meaningful-documentation Namespace prose explains common one-shot/watch phases; public comments document policy precedence, environment ownership and returned versus thrown failures.
 *
 * @evidenceExclude contracts/portability.md#os-neutral-implementation This namespace grouping has no independent native representation; selected operations acknowledge environment, filesystem and process boundaries individually.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Each selected phase/command function owns its processing strategy; grouping those operations introduces no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The namespace owns no cached selection; resolved context reuse belongs to its operations and the watch session.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No persistent resource is acquired by this namespace; synchronous commands and resident sessions have separate owners.
 */
export namespace BuildExecution {
  function runtimeState(): typeof RuntimeIncrementalState {
    const loaded: typeof import("./RuntimeIncrementalState") = require("./RuntimeIncrementalState");
    return loaded.RuntimeIncrementalState;
  }

  function externalEmit(): typeof import("./runExternalEmitProvenance") {
    const loaded: typeof import("./runExternalEmitProvenance") = require("./runExternalEmitProvenance");
    return loaded;
  }

  interface SharedCheck {
    manifest: string;
    linked: string;
    host: ITtscLoadedNativePlugin;
    args: string[];
    tsgoArgs: string | undefined;
    options: RunBuildOptions & { env: NodeJS.ProcessEnv };
    workspaceProjects: boolean;
    timingLabel: string;
  }

  /**
   * Merge extra environment variables over `process.env` for a spawn of the
   * selected TypeScript-Go compiler itself.
   *
   * WARNING (#1726): the compiler never reads `TTSC_NODE_BINARY`, which only
   * plugin sidecars consume. Selecting it streamed the 85 MB Node executable
   * twice and probed it on every launch, plugins or not, about 0.2 s of a 0.5 s
   * build without plugins.
   */
  function compilerEnv(
    extra: NodeJS.ProcessEnv | undefined,
  ): NodeJS.ProcessEnv {
    return SidecarEnvironment.merge(process.env, extra);
  }

  /**
   * Build the environment for a native plugin spawn. Injects `TTSC_TSGO_BINARY`
   * and `TTSC_TTSX_BINARY` alongside inherited variables, plus
   * `TTSC_PLUGIN_CONFIG_DIR` when the caller declared a plugin config anchor
   * (an embedder compiling through a generated wrapper tsconfig) so config-file
   * discovery walks the real project instead of the wrapper's temp-dir
   * ancestry. For transform-stage plugins, also passes
   * `TTSC_LINKED_PLUGINS_JSON` containing any linked sources so they run inside
   * the same process as the host plugin.
   *
   * Caller-provided values override inherited defaults, except the invocation's
   * selected compiler remains authoritative. Absent per-invocation payloads
   * remove stale inherited state rather than leaking an ancestor's project. The
   * emitting-watch write policy is always cleared here and only the selected
   * build command may arm it for its direct native child. The private
   * diagnostic-completion token is also cleared here; transform dispatch issues
   * a fresh value rather than inheriting another host's proof. The one-shot
   * batch marker `TTSC_BATCH` is set to `"1"` only when `batch` is true and
   * cleared otherwise so an inherited value never reaches a resident child.
   *
   * @evidence contracts/common.md#principled-implementation Environment layering preserves caller overrides while the resolved compiler wins last; per-run compiler/config/link payloads are published or cleared according to invocation ownership, the emitting-watch write policy is cleared until an authorized build child selects it, and TTSC_BATCH is set only for one-shot commands and cleared for resident spawns.
   * @evidence contracts/common.md#clear-and-simple-design Shared environment helpers own merging and key access; runtime discovery precedes the pure composer that owns invocation payload publication.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Supported environment channels convey compiler/plugin context without patching strict sidecar parsers; clearing inherited payloads corrects ownership rather than compensating for a stale ancestor selection.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain config anchoring, linked sources, precedence, batch marking and absent-payload effects without mixing prose into tags.
   * @evidence contracts/portability.md#os-neutral-implementation Native environment helpers normalize Windows key aliases while retaining POSIX case distinctions; node:path builds the default launcher path and binary values remain native executable selections.
   * @evidence contracts/performance.md#efficient-algorithms The Windows caller index serves both the environment merge and all channel reads. Writes address the merged destination directly. Linked selection/projection/JSON adds plugin count and payload work. Ordered runtime-candidate probes are delegated before publication and remain native process costs of this call.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Fresh environment composition depends on current invocation and mutable process environment, and coordinates no persistent producer.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The fresh environment and intermediate linked payload have invocation-local ownership and transfer to the spawn caller. Runtime probe acquisition/timeout/cleanup belongs to the capability owner, not a native-release guarantee made here; this function stores no child handle or global payload.
   */
  export function nativePluginEnv(
    extra: NodeJS.ProcessEnv | undefined,
    execution: ReturnType<typeof resolveExecutionContext>,
    plugin?: ITtscLoadedNativePlugin,
    tsgoArgs?: string,
    batch = false,
    linkedManifest?: Parameters<typeof publishLinkedTransformPlugins>[1],
  ): NodeJS.ProcessEnv {
    const env = SidecarEnvironment.merge(process.env, {
      ...(execution.pluginConfigDir === undefined
        ? {}
        : { TTSC_PLUGIN_CONFIG_DIR: execution.pluginConfigDir }),
      TTSC_TTSX_BINARY:
        process.env.TTSC_TTSX_BINARY ?? packagedLauncherPath("ttsx.js"),
    });
    const channels = SidecarEnvironment.channels(env, extra, "merge");
    channels.write("TTSC_TSGO_BINARY", execution.tsgo.binary);
    const node = (execution.edges?.node ?? resolveNodeBinary)(
      env,
      execution.projectRoot,
      execution.identities,
    );
    // This opt-in belongs to an emitting watch child, never to a nested build
    // or a host reached through an inherited process environment.
    channels.write("TTSC_WATCH_WRITE_IF_CHANGED", undefined);
    return composeNativePluginEnv(
      env,
      extra,
      execution,
      node,
      plugin,
      tsgoArgs,
      batch,
      linkedManifest,
      channels,
    );
  }

  /**
   * Publish this invocation's payloads into its already layered environment.
   *
   * The caller owns the fresh environment and the selected Node executable.
   * Executable capability discovery remains at the native spawn boundary; this
   * composer only writes protocol values and removes stale payloads. The
   * invocation's opened content-identity store supplies native config-loader
   * scratch placement, or clears an inherited store when none was opened. A
   * completion token from another invocation is always cleared; only the
   * command dispatcher may issue one for its direct transform host.
   * `TTSC_BATCH` is written `"1"` when `batch` is true and cleared otherwise so
   * a resident child never inherits an ancestor's one-shot marker.
   *
   * @evidence contracts/common.md#principled-implementation The selected compiler and Node executable own their channels; config, content-identity scratch root, forwarded arguments, batch marker and linked transforms are published or cleared according to this invocation and explicit caller ownership.
   * @evidence contracts/common.md#clear-and-simple-design A synchronous payload composer consumes the existing merged environment, keeping native executable discovery in nativePluginEnv without copying environment layers again.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Supplied executable selections are preserved without guessing capabilities, launching a substitute producer or mutating the global environment.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the required fresh layered environment, caller ownership, batch marker policy and the separation of runtime discovery from protocol publication.
   * @evidence contracts/portability.md#os-neutral-implementation SidecarEnvironment preserves native Windows name identity and POSIX spelling; executable values are supplied native paths rather than shell commands.
   * @evidence contracts/performance.md#efficient-algorithms Protocol channel reads/writes include Windows environment-name scans and key-text costs. Transform-stage publication also filters P native plugins and projects/JSON-serializes linked config/name/stage values with ordinary JSON conversion/error semantics. No capability subprocess or extra environment-layer merge is performed by this composer.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Invocation-owned writes apply to current mutable caller state rather than a reusable producer computation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The supplied environment remains caller-owned and is returned without retaining it or acquiring a child process.
   */
  export function composeNativePluginEnv(
    env: NodeJS.ProcessEnv,
    extra: NodeJS.ProcessEnv | undefined,
    execution: ReturnType<typeof resolveExecutionContext>,
    nodeBinary: string | undefined,
    plugin?: ITtscLoadedNativePlugin,
    tsgoArgs?: string,
    batch = false,
    linkedManifest?: Parameters<typeof publishLinkedTransformPlugins>[1],
    channels = SidecarEnvironment.channels(env, extra),
  ): NodeJS.ProcessEnv {
    CompilerProjectSelection.assertCurrent(execution.compilerSelection);
    channels.write("TTSC_DIAGNOSTICS_COMPLETION_TOKEN", undefined);
    channels.write(BATCH_ENV, batch ? "1" : undefined);
    channels.write("TTSC_NODE_BINARY", nodeBinary);
    channels.write("TTSC_PNPM_WORKSPACE_HELPER", PnpmWorkspace.helperPath);
    channels.write("TTSC_TSGO_BINARY", execution.tsgo.binary);
    channels.write(
      "TTSC_NATIVE_PLUGIN_RECORD_ROOT",
      execution.identities?.root,
    );
    // Forwarded tsgo argv is per-invocation state this host owns, exactly like
    // the config anchor below: publish this run's payload, or drop whatever an
    // ancestor ttsc process left behind when this lane forwards nothing.
    if (tsgoArgs !== undefined) {
      channels.write(TSGO_ARGS_ENV, tsgoArgs);
      const compilerArgsCwd = execution.compilerSelection.compilerArgsCwd;
      if (
        compilerArgsCwd !== execution.projectRoot &&
        JSON.parse(tsgoArgs).length !== 0
      ) {
        // WARNING: NEVER reject a host here for not declaring
        // `compilerArgsCwd`. Every native host, a plugin library's own
        // executable such as typia's among them, is built against this
        // installed ttsc's driver (the build replaces
        // github.com/samchon/ttsc/packages/ttsc with it), and that driver's
        // LoadProgram reads this variable beside TTSC_TSGO_ARGS itself. A host
        // that bypasses that fallback ignores the forwarded arguments as a
        // whole, so nothing can resolve against the wrong directory. Libraries
        // published before the capability existed cannot declare it, and
        // rejecting them broke them outright.
        channels.write(TSGO_ARGS_CWD_ENV, compilerArgsCwd);
      } else {
        channels.write(TSGO_ARGS_CWD_ENV, undefined);
      }
    } else {
      clearInheritedTsgoArgs(channels);
    }
    clearInheritedSemanticConfigPath(channels);
    for (const name of [
      CompilationSnapshot.ENV,
      CompilationSnapshot.PUBLISH_ENV,
    ])
      channels.write(name, channels.read(name));
    // The anchor is per-invocation state owned by this host: when this run
    // declared none (and the caller's env does not name one), drop any value
    // inherited from an ancestor ttsc process so a nested build never
    // mis-anchors its plugins at the outer project.
    channels.write(
      "TTSC_PLUGIN_CONFIG_DIR",
      channels.read("TTSC_PLUGIN_CONFIG_DIR") ?? execution.pluginConfigDir,
    );
    const linked =
      plugin?.stage === "transform"
        ? (linkedManifest ??
          linkedNativeCheck.plugins(execution.nativePlugins, channels.read))
        : [];
    publishLinkedTransformPlugins(channels, linked);
    return env;
  }

  /**
   * Finish the setup phase of one build: record its timing, apply the project's
   * own `noEmit`, and report the project's non-TypeScript inputs to a watching
   * caller.
   *
   * Returns a finished `result` alongside effective options when plugin setup
   * failed, so plugin compilation/emission is skipped. An independent no-emit
   * compiler pass may still collect TypeScript diagnostics alongside it.
   * Input-discovery, recovery and caller callback exceptions propagate rather
   * than being converted to another completed setup result.
   *
   * @evidence contracts/common.md#principled-implementation Project noEmit is applied before dispatch; setup failure remains the result while independent diagnostic recovery may supplement it, and successful watch setup reports real dependency snapshots.
   * @evidence contracts/common.md#clear-and-simple-design Preparation separates setup timing, effective options and dependency reporting from compile execution, returning an explicit finished-result alternative.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Setup failure prevents plugin execution instead of retrying a malformed setup; independent type checking preserves the original failure rather than replacing it.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish skipped plugin emission from permitted independent diagnostics and explain watch-input reporting.
   * @evidence contracts/portability.md#os-neutral-implementation Native input discovery delegates spawning and identity reconciliation to the established process/filesystem boundaries; selected execution paths are preserved.
   * @evidence contracts/performance.md#efficient-algorithms Preparation records one optional timing line and applies options, potentially shallow-copying their fields. Applicable recovery/discovery adds argument/env projection, native child/runtime, snapshot or diagnostic text processing; supplied callback work is also part of this call and can throw. Fixed orchestration branches do not bound those inputs or duration.
   * @evidence contracts/performance.md#reuse-equivalent-work The resolved execution and setup result are reused by the build phase instead of reloading plugins or the project.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Preparation returns build-local state and uses synchronous discovery/check operations; retained watch state belongs to its caller.
   */
  export function prepareBuildExecution(
    options: RunBuildOptions,
    timing: BuildTiming.BuildTiming,
    execution: ReturnType<typeof resolveExecutionContext>,
    setupStartedAt: bigint,
  ): {
    buildOptions: RunBuildOptions;
    projectInputs?: ITtscProjectInputSnapshot;
    result?: TtscBuildResult;
  } {
    return WatchInputPublication.run(
      prepareBuildExecutionSteps(options, timing, execution, setupStartedAt),
    );
  }

  /**
   * Await project-input publication before handing a prepared build to its
   * compiler or resident check owner. Publication rejection propagates.
   *
   * @evidence contracts/common.md#principled-implementation The asynchronous runner joins the same preparation sequence's project-input handoff before its result becomes available.
   * @evidence contracts/common.md#clear-and-simple-design The companion changes completion mode while keeping diagnostic recovery, emit policy and discovery in one sequence.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unsettled or rejected publication cannot become successful preparation.
   * @evidence contracts/common.md#meaningful-documentation Native prose identifies the publication barrier and propagated failure.
   * @evidence contracts/portability.md#os-neutral-implementation Native discovery and selected paths remain with the shared preparation sequence.
   * @evidence contracts/performance.md#efficient-algorithms One runner advances the preparation handoff once, retaining the shared discovery and diagnostic work costs.
   * @evidence contracts/performance.md#reuse-equivalent-work The supplied resolved context remains authoritative throughout preparation and its awaited handoff.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The current preparation state survives only until the callback settles or fails; resident handles belong to the caller.
   */
  export function prepareBuildExecutionAsync(
    ...args: Parameters<typeof prepareBuildExecution>
  ): Promise<ReturnType<typeof prepareBuildExecution>> {
    return WatchInputPublication.runAsync(prepareBuildExecutionSteps(...args));
  }

  /**
   * Prepare one selected execution, yielding its discovered project topology
   * before the caller may begin compilation.
   *
   * @evidence contracts/common.md#principled-implementation Setup failures retain their existing recovery policy; successful discovery suspends at the owning watch handoff before returning build options.
   * @evidence contracts/common.md#clear-and-simple-design One preparation sequence serves synchronous, asynchronous and composed build entries.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The sequence publishes actual native discovery and preserves failure results instead of fabricating completed registration.
   * @evidence contracts/common.md#meaningful-documentation Native prose states selection ownership and the barrier before compilation.
   * @evidence contracts/portability.md#os-neutral-implementation Project-input discovery delegates native processes and path reconciliation to their existing boundaries.
   * @evidence contracts/performance.md#efficient-algorithms Preparation retains one timing update, option projection and optional native discovery; callback completion adds one suspension rather than repeated discovery.
   * @evidence contracts/performance.md#reuse-equivalent-work The resolved context and setup result are passed to the next phase without another plugin load.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Build-local options and discovered snapshot remain live during publication; the sequence acquires no resident handle.
   */
  export function* prepareBuildExecutionSteps(
    options: RunBuildOptions,
    timing: BuildTiming.BuildTiming,
    execution: ReturnType<typeof resolveExecutionContext>,
    setupStartedAt: bigint,
  ): WatchInputPublication.Sequence<{
    buildOptions: RunBuildOptions;
    projectInputs?: ITtscProjectInputSnapshot;
    result?: TtscBuildResult;
  }> {
    if (
      execution.nativePlugins.length > 0 ||
      execution.pluginSetupFailure !== undefined
    ) {
      BuildTiming.recordTiming(
        timing,
        "ttsc plugin setup time",
        setupStartedAt,
      );
    }
    const buildOptions = applyProjectNoEmit(options, execution);
    if (execution.pluginSetupFailure !== undefined) {
      return {
        buildOptions,
        result: appendTypeScriptDiagnosticsAfterPluginFailure(
          execution.pluginSetupFailure,
          buildOptions,
          execution,
        ),
      };
    }
    if (options.onProjectInputs !== undefined) {
      const projectInputs = yield* discoverNativeProjectInputs(
        options,
        execution,
      );
      return { buildOptions, projectInputs };
    }
    return { buildOptions };
  }

  /**
   * Run the compile phase of a prepared build.
   *
   * With native plugins, check-stage hosts run first and a failure stops the
   * build (with TypeScript diagnostics collected separately when the host did
   * not report them); transform-stage hosts then emit through one shared host.
   * Without plugins, TypeScript-Go runs directly.
   *
   * The supported format lane supplies emit:false and returns after configured
   * checks without a later type-check or transform pass; conflicting internal
   * emit/format selections are not validated here. Launch and compatibility
   * errors may throw. Required emit provenance keeps the selected producer: an
   * opted-in native host reports its captured generation, while the direct
   * compiler adapter admits only a stable observed selection and supported
   * output layout. Unknown ownership remains explicit for consumers rather than
   * guessed. Native runtime stages share one invocation-owned read-once view;
   * configured checks followed by the exact installed compiler emit through its
   * matching native target, while custom compiler executables remain
   * delegated.
   *
   * @evidence contracts/common.md#principled-implementation Ordered checks block emit on failure and retain negotiated same-generation input observations for the actual check verb; effectful fix/format results keep their distinct command contract without fabricated reusable check metadata; transforms use one compatible host. Normally completed native partial emission and supported stable external emission can retain actual-write provenance alongside unchanged nonzero status, while interrupted or unknown generations establish no proof.
   * @evidence contracts/common.md#clear-and-simple-design This dispatcher owns phase policy while argv, spawning, normalization and fallback comparison remain shared helpers used by one-shot and watch lanes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Format bypass follows its write-only contract; capability-based diagnostics/provenance and failure fallback preserve supported producer semantics without plugin-name shortcuts, foreign mutation or filename-based ownership guesses.
   * @evidence contracts/common.md#meaningful-documentation Native prose states ordering, format effects and thrown boundary failures; branch comments explain nonobvious emission and display policies.
   * @evidence contracts/portability.md#os-neutral-implementation Commands preserve native executable/argv/cwd boundaries; provenance uses a canonical unique temporary directory and absolute native wire paths without post-compile realpath reconstruction or OS-derived case folding.
   * @evidence contracts/performance.md#efficient-algorithms Plugin/stage selection scans the configured population; each command includes argv/env publication and native runtime probes under its helpers. Required proof adds artifact or external inspection/JSON/source-executable observation work, plus association/path processing. Native runtime snapshot stages parse the preceding full document and dirty stages serialize/write its complete captured population. Accumulating phase reports can recopy earlier bytes; there is no supplied bound on total reports, proof bytes or child duration.
   * @evidence contracts/performance.md#reuse-equivalent-work A check host declaring TypeScript diagnostics avoids an equivalent extra successful check, while compatible transform plugins share one host; effectful configured checks still execute in order. Captured answers are shared only across the sequential native stages of this invocation, independently of later cache admission.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Phase results and command/proof records stay build-local and returned data transfer to the caller, with uncapped report/association bytes. Native proof setup observes ownership before finally, so setup failure can leave allocation unclaimed; accepted artifacts reach identity-checked cleanup attempts. Replaced parents remain untouched. Cleanup aggregates an earlier throw or nonzero result; other cleanup errors propagate without certifying release. The snapshot coordinator attempts identity-checked transport cleanup and retains an original error or completed result when cleanup fails. Captured text and full document buffers follow reached input bytes without a cap. Delegated capture/descendant release remains with its owner; no resident history is retained here.
   */
  export function runPreparedBuild(
    options: RunBuildOptions,
    timing: BuildTiming.BuildTiming,
    execution: ReturnType<typeof resolveExecutionContext>,
    buildOptions: RunBuildOptions,
  ): TtscBuildResult {
    if (
      buildOptions.forceEmitProvenance === true &&
      execution.nativePlugins.length !== 0
    )
      return CompilationSnapshot.run(
        buildOptions.env,
        execution.projectRoot,
        [
          path.dirname(execution.tsconfig),
          ...systemTempOutsideProject.invocationRoot(
            options.cwd ?? process.cwd(),
          ),
        ],
        (env) =>
          runPreparedSnapshotBuild(options, timing, execution, {
            ...buildOptions,
            env,
          }),
      );
    return runPreparedSnapshotBuild(options, timing, execution, buildOptions);
  }

  /** Execute one already selected build without replacing compiler authority. */
  function runPreparedSnapshotBuild(
    options: RunBuildOptions,
    timing: BuildTiming.BuildTiming,
    execution: ReturnType<typeof resolveExecutionContext>,
    buildOptions: RunBuildOptions,
  ): TtscBuildResult {
    if (execution.compilerSelection.inspectionError !== undefined) {
      const diagnosed = runTsgo(execution, [], buildOptions);
      if (diagnosed.status !== 0) return diagnosed;
      return {
        ...diagnosed,
        status: 2,
        stderr:
          diagnosed.stderr +
          `ttsc: compiler project selection unavailable: ${String(execution.compilerSelection.inspectionError)}\n`,
      };
    }
    if (execution.nativePlugins.length > 0) {
      const shared =
        execution.sharedCheck === undefined
          ? planSharedNativeCheck(buildOptions, execution)
          : (execution.sharedCheck ?? undefined);
      const consumer =
        shared === undefined
          ? runNativeCheckPlugins(buildOptions, execution, timing)
          : runSharedNativeCheck(shared, execution, timing);
      if (consumer.status !== 0 || buildOptions.emit === false) {
        let analyzed = consumer;
        if (consumer.status !== 0) {
          if (
            consumer.processCompletedNormally !== true ||
            consumer.typeScriptDiagnosticsReported !== true
          )
            analyzed = appendTypeScriptDiagnosticsAfterPluginFailure(
              consumer,
              buildOptions,
              execution,
            );
        } else if (shared === undefined && buildOptions.format !== true) {
          // Format is write-only. A check continues through the consumer's
          // normal analyzer before the delegated projects add diagnostics.
          const transformed = runAnalysisTransformHosts(
            buildOptions,
            execution,
            consumer,
            timing,
          );
          if (transformed !== undefined) analyzed = transformed;
          else if (
            !checkPluginsReportTypeScriptDiagnostics(execution.nativePlugins)
          )
            analyzed = appendBuildOutput(
              consumer,
              runTsgo(execution, ["--noEmit"], buildOptions),
            );
        }
        const completed = completeWorkspaceChecks(
          analyzed,
          consumer,
          buildOptions,
          execution.tsconfig,
          execution.projectRoot,
        );
        return completed.status === 0
          ? completed
          : { ...completed, checkFailed: true };
      }

      const checked = completeWorkspaceChecks(
        consumer,
        consumer,
        buildOptions,
        execution.tsconfig,
        execution.projectRoot,
      );
      if (checked.status !== 0) return { ...checked, checkFailed: true };

      return runPreparedEmitPhase(
        buildOptions,
        execution,
        checked,
        execution.nativePlugins.filter(
          (plugin) => plugin.stage === "transform",
        ),
        timing,
      );
    }

    if (buildOptions.format === true) {
      // Format mode is write-only by contract — see the matching
      // short-circuit in the with-native-plugins branch above. When no
      // native plugin is loaded there is nothing for `ttsc format` to
      // rewrite, so emit an empty success result rather than falling
      // through to a tsgo pass that would surface unrelated type errors
      // as if they were format failures.
      return {
        diagnostics: [],
        status: 0,
        stdout: "",
        stderr: "",
      };
    }

    if (
      buildOptions.emit === true &&
      buildOptions.forceEmitProvenance === true &&
      SidecarEnvironment.read(buildOptions.env, PRIVATE_CONFIG_OVERLAY_ENV) &&
      execution.tsgo.packageJson !== "" &&
      !PassthroughFlags.forwardsTerminalTsgoFlag(buildOptions)
    ) {
      // The CLI only sees the physical wrapper. The selected compiler target
      // needs its native VFS to read it at the original config's directory.
      return runSnapshotCompilerBuild(execution, buildOptions);
    }

    const scoped = WatchInputPublication.run(
      workspaceEmit(buildOptions, execution, [], timing),
    );
    if (scoped !== undefined) return scoped;
    const args = TsgoArguments.createTsgoBuildArgs(execution, buildOptions, {
      // `--verbose` promises the emitted-file list on every lane, and the list
      // only exists if tsgo is asked for it. ttsc adds the flag for itself here
      // exactly as it does for `forceListEmittedFiles`, and strips the raw
      // `TSFILE:` lines back out below.
      listEmittedFiles:
        buildOptions.emit !== false &&
        (buildOptions.forceListEmittedFiles === true ||
          buildOptions.quiet === false),
      noEmitOnError:
        buildOptions.emit !== false &&
        buildOptions.skipDiagnosticsCheck !== true &&
        !PassthroughFlags.forwardsTerminalTsgoFlag(buildOptions),
    });
    return runTsgoBuild(execution, buildOptions, args);
  }

  /**
   * Plan a no-emit check whose compiler host already links the check adapter.
   * Different compiler arguments, write commands and stand-alone hosts keep
   * their ordinary dispatch.
   *
   * @evidence contracts/common.md#principled-implementation The native build records the actual linked adapter, and matching compiler arguments admit a common Program for ordinary analysis only.
   * @evidence contracts/common.md#clear-and-simple-design Both one-shot and resident checks use the same plan and existing argument composers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The plan never guesses compatibility from a plugin name or alters the compiler options to make the hosts agree.
   * @evidence contracts/common.md#meaningful-documentation The comment states the native ownership, argument equivalence, and no-write conditions.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths remain separate arguments and SidecarEnvironment owns native environment-name equivalence.
   * @evidence contracts/performance.md#efficient-algorithms The planner scans the current descriptors and compares only command-specific options before composing the accepted arguments.
   * @evidence contracts/performance.md#reuse-equivalent-work A shared check prepares one compiler argument payload. The command and linked registration environment use the same manifest.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller receives the arguments and owns any later child process.
   */
  export function planSharedNativeCheck(
    options: RunBuildOptions,
    execution: ReturnType<typeof resolveExecutionContext>,
  ): SharedCheck | undefined {
    if (
      options.emit !== false ||
      options.fix === true ||
      options.format === true
    )
      return undefined;
    const check = execution.nativePlugins.find((entry) => entry.linkedCheck);
    if (check === undefined || !TsgoArguments.canShareNativeCheck(options))
      return undefined;
    const transforms = execution.nativePlugins.filter(
      (entry) => entry.stage === "transform",
    );
    if (transforms.length === 0) return undefined;
    const lintArgs = NativePluginArguments.createNativeCheckArgs(
      execution,
      options,
      check,
      "",
    );
    if (
      lintArgs.includes("--diagnostics") ||
      lintArgs.includes("--extendedDiagnostics")
    )
      return undefined;
    const host = selectSharedHostPlugin(transforms);
    const workspaceProjects = lintArgs.includes("--workspace-projects");
    if (
      workspaceProjects &&
      (host.capabilities?.workspaceProjectChecks !== true ||
        host.capabilities?.checkObservations !== true)
    )
      return undefined;
    const allLinked = host.kind === "linked";
    const manifest = NativePluginArguments.transformManifest(
      transforms,
      allLinked,
      check,
      allLinked ? "both" : "environment",
    );
    const linked =
      typeof manifest.linked === "string"
        ? manifest.linked
        : NativePluginArguments.serializeNativePlugins(manifest.linked);
    const env = linkedNativeCheck.environment(options.env, lintArgs.slice(1));
    return {
      host,
      manifest: manifest.argv,
      linked,
      args: NativePluginArguments.createNativeBuildArgs(
        execution,
        options,
        transforms,
        undefined,
        manifest.argv,
        host,
      ),
      tsgoArgs: TsgoArguments.createNativeCheckTsgoArgs(execution, options),
      options: {
        ...options,
        env,
      },
      workspaceProjects,
      timingLabel: NativePluginArguments.transformHostTimingLabel(transforms),
    };
  }

  /**
   * Run the shared check once and return that Program's diagnostics and
   * workspace report. The caller applies its ordinary diagnostic recovery and
   * delegated-project policy after the process finishes.
   *
   * @evidence contracts/common.md#principled-implementation A single native check supplies both consumer diagnostic stages and the delegated-project metadata.
   * @evidence contracts/common.md#clear-and-simple-design The runner shares the native command and observation boundary used by one-shot checks while retaining caller-owned recovery.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No second native check is dispatched here and no missing workspace observation is inferred.
   * @evidence contracts/common.md#meaningful-documentation The comment states the source of the report and which policy belongs to the caller.
   * @evidence contracts/portability.md#os-neutral-implementation Project roots and observation artifacts pass through the native spawn helpers.
   * @evidence contracts/performance.md#efficient-algorithms One child receives the prepared arguments, plus an observation file when workspace delegation is enabled or a watch follows the inputs.
   * @evidence contracts/performance.md#reuse-equivalent-work The native check reuses its owning Program for the two stages. This runner does not cache results across requests.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The native observation boundary owns the artifact cleanup; the returned report belongs to the caller.
   */
  export function runSharedNativeCheck(
    plan: NonNullable<ReturnType<typeof planSharedNativeCheck>>,
    execution: ReturnType<typeof resolveExecutionContext>,
    timing: BuildTiming.BuildTiming,
  ): TtscBuildResult {
    const run = (extraArgs: readonly string[]) =>
      runNativePluginCommand(
        plan.host,
        [...plan.args, ...extraArgs],
        plan.options,
        execution,
        "ttsc.check",
        timing,
        plan.timingLabel,
        plan.tsgoArgs,
        plan.linked,
      );
    if (!plan.workspaceProjects && plan.options.onWorkspaceInputs === undefined)
      return run([]);
    const result = runNativeCheckWithObservations(
      plan.host,
      run,
      "check",
      execution.projectRoot,
      [path.dirname(execution.tsconfig), plan.options.cwd ?? process.cwd()],
      plan.workspaceProjects,
    );
    if (result.workspaceInputs !== undefined)
      plan.options.onWorkspaceInputs?.(result.workspaceInputs);
    publishHostInputs(plan.options, result);
    return result;
  }

  /**
   * Complete a synchronous emit and reject asynchronous source handoffs.
   *
   * @evidence contracts/common.md#principled-implementation The common emit sequence owns the actual admission, check and dispatch decisions.
   * @evidence contracts/common.md#clear-and-simple-design The synchronous entry point supplies only the watch completion policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A pending asynchronous registration cannot be treated as complete.
   * @evidence contracts/common.md#meaningful-documentation The prose states the synchronous boundary.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Completion selects no paths or native arguments.
   * @evidence contracts/performance.md#efficient-algorithms Iteration resumes once per source handoff.
   * @evidence contracts/performance.md#reuse-equivalent-work The watch and synchronous caller run one emission algorithm.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The wrapper holds no session state.
   */
  export function runPreparedEmitPhase(
    ...args: Parameters<typeof runPreparedEmitSteps>
  ): TtscBuildResult {
    return WatchInputPublication.run(runPreparedEmitSteps(...args));
  }

  /**
   * Run the emit phase after check plugins and delegated workspace checks have
   * succeeded. Shared by one-shot builds and emitting watch cycles so transform
   * hosts, snapshot compilation and direct TypeScript-Go emission follow one
   * policy. Once a complete check of the Program has passed, the emitting
   * compiler runs with `--noCheck` rather than checking every file again.
   *
   * @evidence contracts/common.md#principled-implementation Transform hosts share one compatible process. A snapshot preserves the native VFS contract. An independent emitter retires the watch's compiler state before changing outputs.
   * @evidence contracts/common.md#clear-and-simple-design One shared emit phase serves both `runPreparedSnapshotBuild` and `ResidentCheckWatchSession`, avoiding duplicated emit dispatch.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unacknowledged transform failures still trigger recovery diagnostics; watch incremental flags remain gated by `WatchIncrementalArgs.select`.
   * @evidence contracts/common.md#meaningful-documentation Native prose identifies the shared one-shot and watch callers and the precondition that checks already passed.
   * @evidence contracts/portability.md#os-neutral-implementation Delegates native process spawning and path resolution to `buildWithNativeCompilerPlugins`, `runSnapshotCompilerBuild` and `runTsgoBuild`.
   * @evidence contracts/performance.md#efficient-algorithms Dispatches to the selected emitter without repeating checks. A resident answer needs no private compiler state. A new command reads its environment once.
   * @evidence contracts/performance.md#reuse-equivalent-work Reuses the already-passed check output and resolved execution context without a second check pass when check plugins reported TypeScript diagnostics; a passed complete check, acknowledged by a check host, lets the emitting compiler skip its own semantic check, and without one the emitting run is the check.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Result buffers transfer to the caller; no resident handle is acquired here.
   */
  export function* runPreparedEmitSteps(
    buildOptions: RunBuildOptions,
    execution: ReturnType<typeof resolveExecutionContext>,
    checked: TtscBuildResult,
    compilers: readonly ITtscLoadedNativePlugin[],
    timing: BuildTiming.BuildTiming,
  ): WatchInputPublication.Sequence<TtscBuildResult> {
    // A check host's acknowledged complete report already checked this
    // Program, and it passed; the emit need not check every file again.
    const reported = checkCoversEmit(checked, execution.nativePlugins);
    // The snapshot emit is the runtime lane (`forceEmitProvenance`). It takes
    // the same passed check as the transform and ordinary lanes, or a lint
    // host's complete report is followed by a second semantic check of every
    // file (samchon/ttsc#2155).
    const reportedOptions = reported
      ? { ...buildOptions, programChecked: true }
      : buildOptions;
    // In the snapshot lane the transform host's build is one spawn and the
    // invocation's last stage (samchon/ttsc#2165).
    const compiled = yield* workspaceEmit(
      buildOptions.forceEmitProvenance === true &&
        compilers.length !== 0 &&
        reportedOptions.env !== undefined
        ? {
            ...reportedOptions,
            env: CompilationSnapshot.lastStage(reportedOptions.env),
          }
        : reportedOptions,
      execution,
      compilers,
      timing,
      checked.programFiles,
    );
    if (compiled !== undefined) {
      return completeNativeTransform(
        checked,
        compiled,
        buildOptions,
        execution,
      );
    }
    if (
      buildOptions.forceEmitProvenance === true &&
      (execution.nativePlugins.length > 0 ||
        (buildOptions.emit === true &&
          Boolean(
            SidecarEnvironment.read(
              buildOptions.env,
              PRIVATE_CONFIG_OVERLAY_ENV,
            ),
          ) &&
          !PassthroughFlags.forwardsTerminalTsgoFlag(buildOptions))) &&
      execution.tsgo.packageJson !== ""
    ) {
      const retiring = reportedOptions.retireCompilerState?.();
      if (retiring) yield retiring;
      return appendBuildOutput(
        checked,
        runSnapshotCompilerBuild(execution, reportedOptions),
        execution.projectRoot,
      );
    }
    const args = TsgoArguments.createTsgoBuildArgs(execution, reportedOptions, {
      listEmittedFiles:
        buildOptions.forceListEmittedFiles === true ||
        (execution.nativePlugins.length === 0 && buildOptions.quiet === false),
      // Without a report that covers this emit, the emitting run finds
      // TypeScript's errors itself and writes nothing then (samchon/ttsc#2487).
      // A plugin's promise to report is no report (samchon/ttsc#2535).
      noEmitOnError:
        !reported &&
        buildOptions.skipDiagnosticsCheck !== true &&
        !PassthroughFlags.forwardsTerminalTsgoFlag(buildOptions),
    });
    const answer: { reply?: ResidentCompileReply } = {};
    let environment = SidecarEnvironment.reader(reportedOptions.env);
    if (residentCompileServes(execution, reportedOptions, environment)) {
      yield reportedOptions.residentCompile!(
        compilerCommand(execution, environment, args),
        execution,
      ).then((reply) => {
        answer.reply = reply;
      });
      // A declined request can resume after the caller's overrides change.
      if (answer.reply === undefined)
        environment = SidecarEnvironment.reader(reportedOptions.env);
    } else {
      // A full emitted-file listing bypasses the host altogether. Its next
      // request could otherwise reuse outputs this command replaced (#3533).
      const retiring = reportedOptions.retireCompilerState?.();
      if (retiring) yield retiring;
    }
    const emitted = runTsgoBuild(
      execution,
      reportedOptions,
      args,
      answer.reply,
      environment,
    );
    // A source joined that the transform plan did not know. If it belongs to
    // another package, that package's transforms write its output again. After
    // a failure, the next cycle plans over the reported files.
    if (
      compilers.length === 0 &&
      WorkspaceTransformPlan.confirm(execution, emitted.programFiles) &&
      emitted.status === 0
    ) {
      const replaced = yield* workspaceEmit(
        reportedOptions,
        execution,
        compilers,
        timing,
        emitted.programFiles,
      );
      if (replaced !== undefined)
        return completeNativeTransform(
          checked,
          replaced,
          buildOptions,
          execution,
        );
    }
    return appendBuildOutput(checked, emitted);
  }

  /**
   * Run the transform hosts of an analysis-only build after its check-stage
   * plugins succeeded, or return undefined when the selection has none.
   *
   * A transform host's `check` verb is the only producer of its own findings
   * (an invalid typia call site, for example), so an analysis build still runs
   * it once. Its output follows the check plugins' output, and a failed host
   * that did not acknowledge a complete TypeScript report gets the independent
   * no-emit recovery pass. The one-shot build and the resident check watch both
   * use this, so a watch cycle reports what a one-shot `ttsc --noEmit` reports
   * for the same files (#1864).
   *
   * @evidence contracts/common.md#principled-implementation The selected transform-stage plugins share one host verified by assertSharedHostCompatibility, and the established check verb, diagnostic acknowledgement and failure recovery decide the result.
   * @evidence contracts/common.md#clear-and-simple-design One operation owns the analysis transform phase for both callers, so the one-shot and resident lanes cannot drift apart.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed host never becomes success, and its unacknowledged report never suppresses the recovery pass.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs state why the host still runs, how its output is ordered, and which callers share the phase.
   * @evidence contracts/portability.md#os-neutral-implementation Execution is delegated to runNativePluginCommand, which keeps the native binary, argv and cwd separate.
   * @evidence contracts/performance.md#efficient-algorithms One filter over the selected plugins and, when any is a transform, one host run plus output merging; the recovery pass runs only after an unacknowledged failure.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A transform host loads its own Program per run; nothing here is retained between runs.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned result transfers to the caller; no process or buffer is retained.
   */
  export function runAnalysisTransformHosts(
    buildOptions: RunBuildOptions,
    execution: ReturnType<typeof resolveExecutionContext>,
    checked: TtscBuildResult,
    timing: BuildTiming.BuildTiming,
  ): TtscBuildResult | undefined {
    const compilers = execution.nativePlugins.filter(
      (plugin) => plugin.stage === "transform",
    );
    if (compilers.length === 0) return undefined;
    assertSharedHostCompatibility(compilers, "emit");
    const compiled = buildWithNativeCompilerPlugins(
      buildOptions,
      execution,
      compilers,
      timing,
    );
    publishHostInputs(buildOptions, compiled);
    return completeNativeTransform(checked, compiled, buildOptions, execution);
  }

  /**
   * Merge a transform host's result with earlier checks. A failing host that
   * did not report its complete compiler diagnostics needs a recovery check.
   *
   * @evidence contracts/common.md#principled-implementation The actual transform status and diagnostic acknowledgement decide whether to collect additional TypeScript diagnostics. Both phases report relative to the selected project root.
   * @evidence contracts/common.md#clear-and-simple-design A shared completion step serves analysis, emit and resident transform results. The process caller retains transport and timing ownership.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A transform failure keeps its status. Only a complete report from that host can avoid recovery after a failure.
   * @evidence contracts/common.md#meaningful-documentation The comment states the merge and recovery boundary.
   * @evidence contracts/portability.md#os-neutral-implementation The selected native project root anchors diagnostic paths. The delegated recovery check owns executable and argument resolution.
   * @evidence contracts/performance.md#efficient-algorithms One result merge compares eligible reports from the two phases. Additional compiler work runs only for a failed response without a complete diagnostic acknowledgement.
   * @evidence contracts/performance.md#reuse-equivalent-work A completed compiler report from the transform stands for the recovery diagnostic pass.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The merged result transfers to the caller and this step retains no process or historical reports.
   */
  export function completeNativeTransform(
    checked: TtscBuildResult,
    compiled: TtscBuildResult,
    buildOptions: RunBuildOptions,
    execution: ReturnType<typeof resolveExecutionContext>,
  ): TtscBuildResult {
    const result = appendBuildOutput(checked, compiled, execution.projectRoot);
    return compiled.status === 0 ||
      compiled.typeScriptDiagnosticsReported === true
      ? result
      : appendTypeScriptDiagnosticsAfterPluginFailure(
          result,
          buildOptions,
          execution,
        );
  }

  /**
   * Answer a forwarded terminal flag whose meaning precedes a project, when no
   * project can be resolved.
   *
   * `ttsc --init` exists to write the starter `tsconfig.json`, and `ttsc --all`
   * / `ttsc -?` only print tsgo's help: none of them needs a project, so a
   * project-resolution failure must not stop them. The classification is
   * `FLAG_SCHEMA`'s (`terminal` + `projectFree`), so marking a further flag
   * project-free needs no edit here.
   *
   * A resolvable project keeps the established lane untouched: the build path
   * still forwards the flag with `-p <tsconfig>` from the project root, so
   * `ttsc --init` inside an existing project still reports tsgo's TS5054
   * instead of writing a second config into the current directory. Returns
   * `null` when this lane does not apply.
   *
   * @evidence contracts/common.md#principled-implementation Schema project-free terminal semantics permit compiler execution after any project resolution failure; an existing selected project returns null so its ordinary compiler answer remains authoritative.
   * @evidence contracts/common.md#clear-and-simple-design A narrow early lane probes project availability before direct terminal execution and leaves all project-dependent builds to shared preparation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The caught resolution failure is legitimate only for commands not requiring a project; ordinary compilation failures do not enter this bypass.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain project-independent commands, existing-project behavior and null applicability; the catch comment states its deliberate broad premise.
   * @evidence contracts/portability.md#os-neutral-implementation Invocation cwd is resolved natively and spawnNative receives executable/argv separately with platform-aware environment merging.
   * @evidence contracts/performance.md#efficient-algorithms Flag selection scans forwarded argument/name text before config IO. An applicable lane includes native cwd/config resolution, binary lookup, argv/env composition without runtime capability work (#1726), complete captured output and diagnostic normalization; one requested command does not bound its native duration or output bytes.
   *
   * @evidence contracts/performance.md#reuse-equivalent-work Compiler selection and the terminal command share one merged environment. The next request takes a fresh snapshot.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources Returned output and diagnostics transfer to the caller without retaining a child handle or config history here. No timeout or output ceiling is supplied; delegated native capture/probe cleanup may be best effort and does not certify descendant release.
   */
  export function runProjectFreeTerminalFlag(
    options: RunBuildOptions,
  ): TtscBuildResult | null {
    if (!PassthroughFlags.forwardsProjectFreeTerminalTsgoFlag(options))
      return null;
    if (options.resolvedProject !== undefined) return null;
    const cwd = path.resolve(options.cwd ?? process.cwd());
    try {
      readProjectConfig({
        cwd,
        projectRoot: options.projectRoot,
        tsconfig: options.tsconfig,
      });
      return null;
    } catch {
      // Any resolution failure takes this branch, not only "not found": a
      // malformed config and an explicitly named missing `-p` path are equally
      // beside the point for a flag whose meaning does not presuppose a project.
      // Forward it to tsgo from the invocation directory instead of failing.
    }
    const env = compilerEnv(options.env);
    const tsgo = resolveTsgo({ ...options, cwd, env });
    const res = (options.edges?.spawn ?? spawnNative)(
      tsgo.binary,
      [...(options.passthrough ?? [])],
      {
        cwd,
        env,
        encoding: "utf8",
      },
    );
    if (res.error) {
      throw new Error(
        `ttsc: failed to spawn ${tsgo.binary}: ${res.error.message}`,
      );
    }
    return normalizeBuildOutput(
      {
        status: res.status ?? 1,
        stdout: outputText(res.stdout),
        stderr: outputText(res.stderr),
      },
      cwd,
    );
  }

  /**
   * A tsconfig-level `noEmit: true` is an analysis-only build unless the user
   * explicitly asks `ttsc --emit` to override it. Treat it like CLI `--noEmit`
   * before composing tsgo/native-host arguments so ttsc does not add emit-only
   * guards around projects that cannot emit.
   *
   * @evidence contracts/common.md#principled-implementation An explicit emit selection takes precedence; only absent selection combined with project noEmit maps to analysis-only options.
   * @evidence contracts/common.md#clear-and-simple-design A small shared option adapter applies project policy once before either native or direct argument composition.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts This reflects declared project and caller policy instead of special-casing particular configs or mutating compiler internals.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains explicit override precedence and why application precedes argument composition.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Selecting an emit boolean accesses no native filesystem, path or process boundary.
   *
   * @evidence contracts/performance.md#efficient-algorithms Two scalar checks return the original options when possible; only a changed policy requires a shallow copy of option fields.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This policy adapter does not coordinate a repeated producer or persistent result.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Option ownership remains with the caller and no retained state or handle is acquired.
   */
  export function applyProjectNoEmit(
    options: RunBuildOptions,
    execution: ReturnType<typeof resolveExecutionContext>,
  ): RunBuildOptions {
    if (options.emit !== undefined || execution.projectNoEmit !== true) {
      return options;
    }
    return { ...options, emit: false };
  }

  /**
   * Whether a check-stage host declares reporting TypeScript's diagnostics, in
   * which case another pass can duplicate already-reported diagnostics. This
   * trusts an explicit descriptor contract; it does not independently measure
   * the completed host's diagnostic completeness or success.
   *
   * @evidence contracts/common.md#principled-implementation Only check-stage descriptors explicitly declaring TypeScript diagnostic reporting satisfy the predicate; transform metadata cannot supply that declaration. The dispatcher owns when it may trust this contract rather than treating a true predicate as observed runtime completeness.
   * @evidence contracts/common.md#clear-and-simple-design One capability query is shared by both analysis and emission orchestration rather than duplicating plugin classifications.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Descriptor semantics drive diagnostic policy without recognizing particular plugin names or trusting a previous passing example.
   * @evidence contracts/common.md#meaningful-documentation Native prose gives the declared reporting premise and why a redundant type check should be avoided.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Inspecting stage/reporting metadata does not access native paths or processes.
   *
   * @evidence contracts/performance.md#efficient-algorithms A short-circuit scan performs O(plugin count) scalar checks without allocating a filtered population.
   * @evidence contracts/performance.md#reuse-equivalent-work This predicate identifies the descriptor guarantee that permits a completed check's TypeScript diagnostics to serve the following build phase; the owning dispatcher determines when it applies.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The capability query retains no descriptor history or process handle.
   */
  export function checkPluginsReportTypeScriptDiagnostics(
    plugins: readonly ITtscLoadedNativePlugin[],
  ): boolean {
    return plugins.some(
      (plugin) =>
        plugin.stage === "check" &&
        plugin.reportsTypeScriptDiagnostics === true,
    );
  }

  /**
   * Whether a finished check stands for the check an emit would repeat.
   *
   * It must have passed, the host must have acknowledged a complete TypeScript
   * report for this run, and a selected check must declare that it gives one.
   *
   * @evidence contracts/common.md#principled-implementation The run's own acknowledgement and the plugin's declared capability are both required.
   * @evidence contracts/common.md#clear-and-simple-design One predicate decides for the snapshot, transform and ordinary emit lanes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A declaration without an acknowledgement, or a failed check, still leads to a checked emit.
   * @evidence contracts/common.md#meaningful-documentation The comment names the three conditions.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation It reads result and descriptor fields.
   * @evidence contracts/performance.md#efficient-algorithms Two field reads precede the scan of the selected plugins.
   * @evidence contracts/performance.md#reuse-equivalent-work A true answer lets the emit skip a semantic check that already passed.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It keeps nothing.
   */
  export function checkCoversEmit(
    checked: Pick<TtscBuildResult, "status" | "typeScriptDiagnosticsReported">,
    plugins: readonly ITtscLoadedNativePlugin[],
  ): boolean {
    return (
      checked.status === 0 &&
      checked.typeScriptDiagnosticsReported === true &&
      checkPluginsReportTypeScriptDiagnostics(plugins)
    );
  }

  /**
   * Preserve a failed plugin's output and status while collecting TypeScript
   * diagnostics through an independent no-emit pass.
   *
   * A sidecar can fail before it loads the project Program, including when a Go
   * panic or another runtime error terminates the process. The plugin failure
   * must still block emit, but it must not hide unrelated errors in the user's
   * TypeScript source. The fallback runs only after a plugin failure, skips
   * modes whose contract intentionally omits diagnostics, and avoids appending
   * a batch the plugin already reported itself. A returned recovery preserves
   * the original status; secondary compiler/environment/normalization errors
   * can propagate before that result merge. NoEmit prevents compiler emission,
   * not unrelated native/cache effects or incremental metadata writes.
   *
   * Check and transform hosts can skip this pass after acknowledging their
   * complete Program report with this invocation's private token. Error output
   * alone can precede Program loading. The acknowledgement avoids checking a
   * different Program without linked plugins and with each referenced project
   * read from its declaration outputs. Legacy hosts keep recovery.
   *
   * @evidence contracts/common.md#principled-implementation An independent no-emit pass adds only unreported diagnostics, seeds an otherwise unstructured plugin failure when needed and restores the original failure status after output merging.
   * @evidence contracts/common.md#clear-and-simple-design Recovery policy, compiler execution and diagnostic identity comparison are separate shared operations, with one result merge preserving the failed producer's ownership.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The second pass addresses a supported failed-sidecar reporting gap; it never retries emission or converts the plugin failure into a successful build.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain independent diagnostics, blocked emission, excluded modes and duplicate suppression; the seeding comment explains structured-consumer visibility.
   * @evidence contracts/portability.md#os-neutral-implementation Compiler execution uses the selected native binary/cwd; diagnostic filenames normalize against the same project root through the shared parser.
   * @evidence contracts/performance.md#efficient-algorithms Excluded modes use scalar checks and the delegated forwarded-frame terminal selector. Applicable recovery adds option copy/pretty filtering, one native compiler check, indexed diagnostic/text selection and output merging; argument/environment/path/report bytes and child runtime remain inputs to the work.
   * @evidence contracts/performance.md#reuse-equivalent-work Existing reported diagnostics suppress equivalent fallback reports, while failed plugin execution cannot guarantee a complete Program check and therefore cannot replace this independent pass.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The fallback runs synchronously without a timeout supplied here. Intermediate failure/check/selected records and text remain live through merge; returned records transfer to the caller and no historical cache is retained. Delegated capture release is best effort, not a certificate that native descendants or failed cleanup resources were released.
   */
  export function appendTypeScriptDiagnosticsAfterPluginFailure(
    failure: TtscBuildResult,
    options: RunBuildOptions,
    execution: ReturnType<typeof resolveExecutionContext>,
  ): TtscBuildResult {
    if (!PluginFailureDiagnostics.shouldCollect(options)) {
      return failure;
    }
    const typechecked = runTsgo(
      execution,
      ["--noEmit"],
      createPluginFailureTypecheckOptions(options),
    );
    const fallback = CompilerDiagnostics.filterReportedTypeScriptDiagnostics(
      failure,
      typechecked,
      execution.projectRoot,
    );
    // Structured consumers (the public API's `IFailure.diagnostics`) never see
    // stdout/stderr, so a plugin failure that reported no parsable diagnostics
    // must be seeded as one before recovered TypeScript diagnostics are appended
    // — otherwise the recovery would replace the plugin error with unrelated
    // type errors instead of surfacing both.
    return PluginFailureDiagnostics.append(failure, fallback);
  }

  /**
   * Make the recovery pass parseable regardless of the user's display flags.
   * This is an internal second pass, so plain output is required to remove only
   * diagnostics that the failed plugin already printed.
   */
  function createPluginFailureTypecheckOptions(
    options: RunBuildOptions,
  ): RunBuildOptions {
    return {
      ...options,
      passthrough: PassthroughFlags.withoutBooleanFlags(
        options.passthrough ?? [],
        ["--pretty"],
      ),
      structuredDiagnostics: true,
    };
  }

  function* workspaceEmit(
    options: RunBuildOptions,
    execution: ReturnType<typeof resolveExecutionContext>,
    compilers: readonly ITtscLoadedNativePlugin[],
    timing: BuildTiming.BuildTiming,
    files?: readonly string[],
  ): WatchInputPublication.Sequence<TtscBuildResult | undefined> {
    if (compilers.length !== 0)
      assertSharedHostCompatibility(compilers, "emit");
    const build = (
      selectedOptions: RunBuildOptions,
      selected: typeof execution,
      plugins: readonly ITtscLoadedNativePlugin[],
    ) =>
      buildWithNativeCompilerPlugins(
        selectedOptions,
        selected,
        plugins,
        timing,
      );
    if (
      options.fix ||
      options.format ||
      PassthroughFlags.forwardsTerminalTsgoFlag(options)
    )
      return compilers.length === 0
        ? undefined
        : build(options, execution, compilers);
    let loader:
      | { env: NodeJS.ProcessEnv; binary: string; cacheDir?: string }
      | undefined;
    return yield* WorkspaceTransformPlan.emit(options, execution, compilers, {
      build,
      files,
      sources: () => listProgramFiles(execution, options),
      load: (tsconfig, onWatchInputs) => {
        if (!loader) {
          const env = inheritedSidecarEnv(options.env, options.binary);
          loader = {
            env,
            binary: resolveBinary({ env }) ?? "",
            cacheDir:
              options.cacheDir ??
              SidecarEnvironment.read(options.env, "TTSC_CACHE_DIR"),
          };
        }
        return (
          options.edges?.plugins ??
          loadNativeHostPath().loadProjectPlugins.steps
        )({
          ...loader,
          onWatchInputs,
          watchReplacementLinks: true,
          workspaceOwner: true,
          cwd: path.dirname(tsconfig),
          tsconfig,
        });
      },
    });
  }

  /**
   * Dispatch a build through the shared-host native plugin. The host plugin is
   * the one that owns the process (non-linked); all other transform plugins
   * ride inside it via the `--plugins-json` flag.
   */
  function buildWithNativeCompilerPlugins(
    options: RunBuildOptions,
    execution: ReturnType<typeof resolveExecutionContext>,
    plugins: readonly ITtscLoadedNativePlugin[],
    timing: BuildTiming.BuildTiming,
  ): TtscBuildResult {
    const { host, manifest } = NativePluginArguments.transformHost(
      plugins,
      execution.nativePlugins,
      options.env,
    );
    const run = (provenancePath?: string): TtscBuildResult =>
      runNativeCheckWithObservations(
        {
          capabilities:
            options.runtimeCacheDir === undefined &&
            options.onWorkspaceInputs === undefined
              ? undefined
              : host.capabilities,
        },
        (observationArgs) =>
          runNativePluginCommand(
            host,
            [
              ...NativePluginArguments.createNativeBuildArgs(
                execution,
                options,
                plugins,
                provenancePath,
                manifest.argv,
                host,
              ),
              ...observationArgs,
            ],
            options,
            execution,
            "ttsc.build",
            timing,
            NativePluginArguments.transformHostTimingLabel(plugins),
            TsgoArguments.createNativeBuildTsgoArgs(execution, options),
            manifest.linked,
          ),
        options.emit === false ? "check" : "build",
        execution.projectRoot,
        [
          path.dirname(execution.tsconfig),
          ...systemTempOutsideProject.invocationRoot(
            options.cwd ?? process.cwd(),
          ),
        ],
      );
    if (options.forceEmitProvenance !== true) return run();
    if (host.capabilities?.emitProvenance === true)
      return captureNativeEmitProvenance(run, execution.projectRoot, [
        path.dirname(execution.tsconfig),
        options.cwd ?? process.cwd(),
      ]);
    // WARNING: NEVER reject a compiler host for lacking `emitProvenance`.
    //
    // Plugin libraries such as typia ship their own Go executable host with its
    // own argv parser, built against whatever ttsc release the user installed.
    // They cannot accept `--emit-provenance-json`, and they will not declare a
    // capability added after they were published. Throwing "does not support
    // required emit provenance" here broke every such library under ttsx and
    // every other provenance-requiring caller at once. A new ttsc requirement
    // must never turn into a hard failure for a host that predates it.
    //
    // Run the host unchanged and observe its ownership from outside instead:
    // the selected tsgo answers the read-only configuration and source-list
    // probes for the same tsconfig, and the outputs whose metadata moved across
    // the run are the host's writes. Layouts those probes cannot cover leave
    // ownership unknown, which the caller reports, exactly as for plain tsgo.
    return externalEmit().runExternalEmitProvenance({
      args: TsgoArguments.createTsgoBuildArgs(execution, options, {
        listEmittedFiles: false,
      }),
      binary: execution.tsgo.binary,
      cwd: execution.compilerSelection.compilerArgsCwd,
      additionalProjectRoots: [
        execution.projectRoot,
        path.dirname(execution.tsconfig),
      ],
      env: compilerEnv(options.env),
      run: () => {
        const result = run();
        return {
          completedNormally: result.processCompletedNormally === true,
          result,
        };
      },
      writes: "observed",
    });
  }

  /**
   * Read an opted-in producer's normally completed emit proof through a unique
   * private artifact, including writes preceding an emit diagnostic. Nonzero
   * status and diagnostics remain unchanged; missing or invalid failed-run
   * metadata supplies no proof. Interrupted runs never admit an artifact.
   * Removal targets only the artifact and its empty, identity-checked
   * directory; a cleanup failure preserves an earlier thrown error or nonzero
   * compiler result as its aggregate cause, including the original diagnostics
   * and text.
   */
  function captureNativeEmitProvenance(
    run: (provenancePath: string) => TtscBuildResult,
    projectRoot: string,
    additionalProjectRoots: readonly string[],
  ): TtscBuildResult {
    const directory = createProjectTempDirectory(
      "ttsc-emit-provenance-",
      projectRoot,
      additionalProjectRoots,
    );
    const ownership = fs.lstatSync(directory);
    const provenancePath = path.join(directory, "emitted-sources.json");
    let completed: TtscBuildResult | undefined;
    let failed = false;
    let failure: unknown;
    try {
      const result = run(provenancePath);
      completed = result;
      if (result.processCompletedNormally !== true) return result;
      let value: unknown;
      try {
        assertEmitProvenanceDirectory(directory, ownership);
        if (!fs.lstatSync(provenancePath).isFile())
          throw new Error(
            "ttsc: native emit provenance is not an ordinary file",
          );
        value = JSON.parse(fs.readFileSync(provenancePath, "utf8"));
      } catch (error) {
        if (
          result.status !== 0 &&
          (error instanceof SyntaxError ||
            (error as NodeJS.ErrnoException).code === "ENOENT")
        )
          return result;
        throw new Error("ttsc: native emit provenance could not be read", {
          cause: new AggregateError([result, error]),
        });
      }
      if (!isEmitProvenance(value)) {
        if (result.status !== 0) return result;
        throw new Error(
          "ttsc: native compiler returned invalid emit provenance",
          {
            cause: result,
          },
        );
      }
      return { ...result, emittedSources: value };
    } catch (error) {
      failed = true;
      failure = error;
      throw error;
    } finally {
      try {
        assertEmitProvenanceDirectory(directory, ownership);
        fs.rmSync(provenancePath, { force: true });
        fs.rmdirSync(directory);
      } catch (error) {
        if (failed) {
          throw new AggregateError(
            [failure, error],
            "ttsc: native emit provenance failed and its private artifact could not be released",
            { cause: failure },
          );
        }
        if (completed !== undefined && completed.status !== 0) {
          throw new AggregateError(
            [completed, error],
            `ttsc: native compiler exited with status ${String(completed.status)} and its private emit provenance artifact could not be released`,
            { cause: completed },
          );
        }
        throw error;
      }
    }
  }

  /** Refuse artifact IO or deletion through a replaced private directory. */
  function assertEmitProvenanceDirectory(
    directory: string,
    captured: fs.Stats,
  ): void {
    const current = fs.lstatSync(directory);
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.dev !== captured.dev ||
      current.ino !== captured.ino
    )
      throw new Error(
        "ttsc: native emit provenance directory ownership changed",
      );
  }

  /**
   * Validate the native wire representation without re-resolving compile-time
   * identities against a potentially changed filesystem. Empty and ambiguous
   * source lists stay intact; they cannot justify unique runtime routing.
   */
  function isEmitProvenance(
    value: unknown,
  ): value is Record<string, readonly string[]> {
    return (
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.entries(value).every(
        ([output, sources]) =>
          isAbsoluteLocalProjectInputPath(output) &&
          Array.isArray(sources) &&
          sources.every(
            (source: unknown) =>
              typeof source === "string" &&
              isAbsoluteLocalProjectInputPath(source),
          ),
      )
    );
  }

  /**
   * Run `tsgo -p <tsconfig> [extraArgs]` and return the normalized result. Used
   * for the no-emit type-check pass that precedes file emission.
   *
   * `extraArgs` follow the forwarded flags: they are this pass's own contract
   * (`--noEmit`), and a runtime build that re-enables emit after the user's
   * flags must not turn its check pass into a second emit.
   *
   * A caller that passed `--listFiles` names `programFiles`: the printed list
   * then becomes the result's `programFiles`, and `"hidden"` also removes it
   * from the displayed output.
   *
   * @evidence contracts/common.md#principled-implementation Pass-owned extra flags follow forwarded flags, so noEmit cannot be overridden into accidental emission; output isolation remains final even for incremental build information.
   * @evidence contracts/common.md#clear-and-simple-design One synchronous compiler boundary composes diagnostics/threading and delegates normalization, serving all independent check operations.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Supported compiler options express the check contract without intercepting writes or replacing compiler APIs; spawn errors remain errors.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains the no-emit use and load-bearing argument precedence.
   * @evidence contracts/portability.md#os-neutral-implementation spawnNative uses the selected executable, separate argv and project cwd; environment composition handles native variable aliases and output text decoding is explicit UTF-8.
   * @evidence contracts/performance.md#efficient-algorithms One argv composition includes delegated option-presence classification, threading/isolation text and argument copies. Environment composition only layers variables; the compiler reads no Node selection, so no runtime capability probe precedes the launch (#1726). Complete capture/decoding and diagnostic normalization follow. Work/storage depend on argument/env/path/report bytes and native child work, without an asserted measured cost ranking.
   *
   * @evidence contracts/performance.md#reuse-equivalent-work A watch check supplies the environment reader it used to report options. Independent commands take their own snapshot.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources The synchronous compiler call has no timeout or output-byte ceiling supplied here. Output/diagnostic records transfer to the caller; delegated file capture attempts cleanup with suppressed errors, so native release and inherited descendants are not certified by returning.
   */
  export function runTsgo(
    execution: ReturnType<typeof resolveExecutionContext>,
    extraArgs: readonly string[],
    options: RunBuildOptions,
    programFiles?: "displayed" | "hidden",
    environment?: () => NodeJS.ProcessEnv,
  ): TtscBuildResult {
    CompilerProjectSelection.assertCurrent(execution.compilerSelection);
    const res = (options.edges?.spawn ?? spawnNative)(
      execution.tsgo.binary,
      checkArgs(execution, extraArgs, options),
      {
        cwd: execution.compilerSelection.compilerArgsCwd,
        additionalProjectRoots: [
          execution.projectRoot,
          path.dirname(execution.tsconfig),
        ],
        env: environment?.() ?? compilerEnv(options.env),
        encoding: "utf8",
        pipe: execution.tsgo.packageJson !== "",
      },
    );
    if (res.error) {
      throw new Error(
        "ttsc: failed to spawn " +
          execution.tsgo.binary +
          ": " +
          res.error.message,
      );
    }
    const stdout = outputText(res.stdout);
    const listed =
      programFiles === undefined || res.status === null
        ? undefined
        : CompilerProgramFiles.split(stdout);
    const known =
      listed === undefined
        ? undefined
        : wholeProgramFiles(execution, options, {
            files: listed.files,
            status: res.status,
            stdout,
          });
    return normalizeBuildOutput(
      {
        ...(known === undefined ? {} : { programFiles: known }),
        status: res.status ?? 1,
        stdout:
          listed !== undefined && programFiles === "hidden"
            ? listed.rest
            : stdout,
        stderr: outputText(res.stderr),
      },
      execution.projectRoot,
    );
  }

  /** The arguments of one compiler run that emits nothing. */
  function checkArgs(
    execution: ReturnType<typeof resolveExecutionContext>,
    extraArgs: readonly string[],
    options: RunBuildOptions,
  ): string[] {
    return [
      "-p",
      execution.tsconfig,
      ...TsgoArguments.createTsgoDiagnosticArgs(options),
      ...TsgoArguments.createTsgoThreadingArgs(options),
      ...(options.passthrough ?? []),
      ...extraArgs,
      ...TsgoArguments.isolatedTsgoOutputArgs(options, true),
      ...CompilerProjectSelection.readGuard(
        execution.compilerSelection,
        options.passthrough,
      ),
    ];
  }

  /** One compiler run as a process starts it, for a host that answers it. */
  function compilerCommand(
    execution: ReturnType<typeof resolveExecutionContext>,
    environment: () => NodeJS.ProcessEnv,
    args: readonly string[],
  ): Parameters<NonNullable<RunBuildOptions["residentCompile"]>>[0] {
    CompilerProjectSelection.assertCurrent(execution.compilerSelection);
    return {
      args,
      cwd: execution.compilerSelection.compilerArgsCwd,
      get env() {
        return environment();
      },
    };
  }

  /**
   * Whether the watch's resident compiler host may answer this selection's
   * compiler runs (samchon/ttsc#2601).
   *
   * Its state covers the outputs of an ordinary build. A runtime proof belongs
   * to one process, a private output place and a printed trace too, a print
   * request is no build, and a user's list of emitted files has to be that of a
   * full run.
   */
  function residentCompileServes(
    execution: ReturnType<typeof resolveExecutionContext>,
    options: RunBuildOptions,
    environment: () => NodeJS.ProcessEnv,
  ): boolean {
    if (
      options.residentCompile === undefined ||
      options.forceEmitProvenance === true ||
      options.runtimeCacheDir !== undefined ||
      options.onResolutionTrace !== undefined ||
      options.isolateOutputsTo !== undefined ||
      options.privateOutputDestinations !== undefined ||
      PassthroughFlags.forwardsTerminalTsgoFlag(options)
    )
      return false;
    const effective = effectiveOptions(execution, options, environment);
    return effective !== null && effective("listEmittedFiles") !== true;
  }

  /** A host's answer in the shape of a finished compiler process. */
  function residentCompileResult(
    options: RunBuildOptions,
    reply: ResidentCompileReply,
  ): Parameters<typeof normalizeBuildOutput>[0] {
    CompilerProgramFiles.remember(options.lastProgramFile, reply.programFiles);
    return {
      ...(reply.programFiles === undefined
        ? {}
        : { programFiles: reply.programFiles }),
      status: reply.status,
      stderr: reply.stderr,
      stdout: reply.stdout,
    };
  }

  /**
   * Answer one watch cycle's no-emit check from the resident compiler host.
   *
   * @returns Undefined when no host serves the selection or none answered. The
   *   caller then runs {@link runWatchTypeCheck}.
   * @evidence contracts/common.md#principled-implementation The host gets the arguments the compiler process would get, without the flags that only serve a process: a file list to read and a private place for its state.
   * @evidence contracts/common.md#clear-and-simple-design The session owns the host, and this operation only the command and the shape of its answer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing answer is returned as missing, so the compiler itself reports the cycle.
   * @evidence contracts/common.md#meaningful-documentation The result states when nothing is answered and who runs instead.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The paths are those of the selected execution and cross unchanged.
   * @evidence contracts/performance.md#efficient-algorithms One request; the host updates its Program for the changed files.
   * @evidence contracts/performance.md#reuse-equivalent-work The option query and host launch share one environment. A running host needs no launch environment and reuses its Program and file list.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The session owns the host, and the result transfers to the caller.
   */
  export async function residentWatchTypeCheck(
    execution: ReturnType<typeof resolveExecutionContext>,
    options: RunBuildOptions,
  ): Promise<TtscBuildResult | undefined> {
    const environment = SidecarEnvironment.reader(options.env);
    if (!residentCompileServes(execution, options, environment))
      return undefined;
    const reply = await options.residentCompile!(
      compilerCommand(
        execution,
        environment,
        checkArgs(execution, ["--noEmit"], options),
      ),
      execution,
    );
    return reply === undefined
      ? undefined
      : normalizeBuildOutput(
          residentCompileResult(options, reply),
          execution.projectRoot,
        );
  }

  /**
   * List the Program's files before an emit that shares them out by project.
   *
   * @returns No file when the compiler found none, which the build then reports
   *   with its reason. A list that may be a part throws: every source missing
   *   from it would be emitted without the transforms of its project.
   * @evidence contracts/common.md#principled-implementation The compiler's own list is taken only when it is known to be whole.
   * @evidence contracts/common.md#clear-and-simple-design runTsgo owns the process, and this operation only the question and the refusal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A cut list neither stands for the Program nor for an empty one.
   * @evidence contracts/common.md#meaningful-documentation The result states what no file means and when the call throws.
   * @evidence contracts/portability.md#os-neutral-implementation An ended compiler is refused alike with and without an exit status.
   * @evidence contracts/performance.md#efficient-algorithms One compiler run and one pass over its lines.
   * @evidence contracts/performance.md#reuse-equivalent-work A listing uses no previous proof. Its answer can certify a subsequent failed build in this watch.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The watch keeps at most its current list. The process has exited before the result returns.
   */
  export function listProgramFiles(
    execution: ReturnType<typeof resolveExecutionContext>,
    options: RunBuildOptions,
  ): readonly string[] {
    const { diagnostics, programFiles, status, stderr, stdout } = runTsgo(
      execution,
      CompilerProgramFiles.LISTING_ARGS,
      { ...options, lastProgramFile: undefined },
      "displayed",
    );
    if (programFiles !== undefined) {
      CompilerProgramFiles.remember(options.lastProgramFile, programFiles);
      return programFiles;
    }
    if (
      status !== 0 &&
      (diagnostics.length === 0 ||
        CompilerProgramFiles.split(stdout || stderr).files.length !== 0)
    )
      throw new Error(
        `ttsc.build: the compiler ended with status ${status} before its list of files was whole`,
      );
    CompilerProgramFiles.remember(options.lastProgramFile, []);
    return [];
  }

  /**
   * The files of a run's Program, or undefined when nothing proves them.
   *
   * A watch, which supplies `lastProgramFile`, would list the project after a
   * refused list. The listing runs here so its counted answer can prove the
   * lists of the next failing runs. Otherwise a project that
   * fails from its first build is listed in every cycle. When that listing
   * fails too, the watch lists and reports the failure.
   */
  function wholeProgramFiles(
    execution: ReturnType<typeof resolveExecutionContext>,
    options: RunBuildOptions,
    run: { files: readonly string[]; status: number | null; stdout: string },
  ): readonly string[] | undefined {
    const last = options.lastProgramFile;
    if (CompilerProgramFiles.known(run, last)) return run.files;
    // A run that named no file failed before it had a Program.
    if (last === undefined || run.status === null || run.files.length === 0)
      return undefined;
    let files: readonly string[];
    try {
      files = listProgramFiles(execution, options);
    } catch {
      return undefined;
    }
    return files.length === 0 ? undefined : files;
  }

  /**
   * Run one watch cycle's upstream no-emit check and report the Program it
   * loaded.
   *
   * The same `tsc` run answers `--listFiles`, so the cycle's topology learns
   * the root project's membership without a second compiler run (#1865); the
   * list stays visible when the user's own options enable `listFiles`. When the
   * session supplies a private build-info file and the effective options choose
   * no incremental state or emitted-file listing of their own (`incremental`,
   * `composite`, `tsBuildInfoFile` or `listEmittedFiles`), the run keeps
   * upstream incremental state there, so a later cycle re-checks only what the
   * compiler finds affected (#1866). A plugin-free project is still compiled by
   * the installed `tsc` alone, and the file lives outside the project and its
   * cache. Unreadable effective options leave the run non-incremental rather
   * than guessing.
   *
   * @evidence contracts/common.md#principled-implementation Membership is the upstream compiler's own `--listFiles` answer for this run, and incremental state is the upstream `--incremental` program; the user's explicit incremental choices are forwarded untouched.
   * @evidence contracts/common.md#clear-and-simple-design runTsgo owns the process and list separation; this operation only selects the cycle's flags from the effective options.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No diagnostic is cached by ttsc: the compiler decides what is affected and replays its own per-file diagnostics, and unreadable options select the plain run.
   * @evidence contracts/common.md#meaningful-documentation Native prose states both flags' purpose, the user-option precedence and where the state lives.
   * @evidence contracts/portability.md#os-neutral-implementation The build-info path is a native absolute path passed as one argv element; listed paths are resolved with path.resolve.
   * @evidence contracts/performance.md#efficient-algorithms One effective-option read and one check. Only eligible options open the private file. Splitting stdout costs one pass. An unproved partial list needs another compiler command.
   * @evidence contracts/performance.md#reuse-equivalent-work The option query and check share one environment. Upstream build info carries check results across cycles, and the reported list replaces the topology's own listing.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The build-info file belongs to the session that supplied it; the returned list transfers to the caller.
   */
  export function runWatchTypeCheck(
    execution: ReturnType<typeof resolveExecutionContext>,
    options: RunBuildOptions,
    buildInfoFile: Parameters<typeof WatchIncrementalArgs.select>[2],
  ): TtscBuildResult {
    const environment = SidecarEnvironment.reader(options.env);
    const effective = effectiveOptions(execution, options, environment);
    const incremental = WatchIncrementalArgs.select(
      options,
      effective,
      buildInfoFile,
    );
    // The compiler prints `--explainFiles` in place of its file list, so that
    // run reports no membership and the watch lists.
    if (effective?.("explainFiles") === true)
      return runTsgo(
        execution,
        ["--noEmit", ...incremental],
        options,
        undefined,
        environment,
      );
    return runTsgo(
      execution,
      ["--noEmit", "--listFiles", "true", ...incremental],
      options,
      effective?.("listFiles") === true ? "displayed" : "hidden",
      environment,
    );
  }

  /**
   * Read the options a compiler run of this selection takes effect with.
   *
   * With a response file the compiler itself answers, in a process of its own.
   * Its answer stands for the selection, which a watch drops when a
   * configuration or response file changes (samchon/ttsc#2475), and
   * `assertCurrent` refuses a changed response file before each run.
   */
  function effectiveOptions(
    execution: ReturnType<typeof resolveExecutionContext>,
    options: RunBuildOptions,
    environment: () => NodeJS.ProcessEnv,
  ): ReturnType<typeof readEffectiveCompilerOptions> {
    const { compilerArgsCwd } = execution.compilerSelection;
    const question = JSON.stringify(options.passthrough ?? []);
    const known = shownOptions.get(execution.compilerSelection);
    if (known?.question === question) return known.answer;
    const answer = readEffectiveCompilerOptions(
      execution.project,
      options.passthrough,
      execution.tsgo.binary,
      environment,
      compilerArgsCwd,
      // A runtime build asks again in each run that compiles.
      () =>
        options.runtimeCacheDir === undefined
          ? undefined
          : (execution.identities ??
            PluginContentIdentities.open({
              projectRoot: execution.projectRoot,
              cacheDir: path.dirname(options.runtimeCacheDir),
              env: environment(),
            })),
    );
    if (answer !== null)
      shownOptions.set(execution.compilerSelection, { answer, question });
    return answer;
  }

  /** The last answer of {@link effectiveOptions} for each live selection. */
  const shownOptions = new WeakMap<
    ReturnType<typeof CompilerProjectSelection.read>,
    {
      answer: ReturnType<typeof readEffectiveCompilerOptions>;
      question: string;
    }
  >();

  /** Emit through the selected upstream target's native VFS after native checks. */
  function runSnapshotCompilerBuild(
    execution: ReturnType<typeof resolveExecutionContext>,
    options: RunBuildOptions,
  ): TtscBuildResult {
    const emitDir =
      typeof options.isolateOutputsTo === "string"
        ? path.resolve(options.isolateOutputsTo)
        : undefined;
    const useIncremental =
      options.runtimeIncrementalEmit === true &&
      emitDir !== undefined &&
      !PassthroughFlags.forwardsTerminalTsgoFlag(options);
    const seed = useIncremental
      ? options.runtimeIncrementalSeedEmit?.()
      : undefined;
    if (useIncremental && seed === undefined)
      options.runtimeIncrementalSeedCheckOnly?.();
    const runOnce = (
      incremental: boolean,
      activeSeed: RuntimeIncrementalState.EmitSeed | undefined,
    ): {
      result: TtscBuildResult;
      seedFailed: boolean;
    } => {
      const forwarded = TsgoArguments.createNativeBuildTsgoArgs(
        execution,
        incremental
          ? {
              ...options,
              passthrough: [
                ...(options.passthrough ?? []),
                "--incremental",
                "true",
              ],
            }
          : options,
      );
      // The emit is the invocation's last stage (samchon/ttsc#2165).
      const env = CompilationSnapshot.lastStage(
        SidecarEnvironment.merge(options.env, {
          // createNativeBuildTsgoArgs already returns JSON-encoded argv. Forward
          // it unchanged: encoding it again sends a JSON string to the Go driver's
          // []string decoder and prevents every nonempty snapshot emit payload.
          [TSGO_ARGS_ENV]: forwarded,
          [TSGO_ARGS_CWD_ENV]: execution.compilerSelection.compilerArgsCwd,
        }),
      );
      const compiled = loadNativeHostPath().compileProjectInMemory({
        cwd: execution.projectRoot,
        projectRoot: execution.projectRoot,
        tsconfig: execution.tsconfig,
        env,
        plugins: [],
        cacheDir: options.cacheDir,
        edges: options.edges,
        incrementalEmit: incremental,
      });
      const rendered = CompilerDiagnostics.renderSilentFailure(compiled.result);
      const emittedFiles: string[] = [];
      if (
        SidecarEnvironment.read(options.env, PRIVATE_CONFIG_OVERLAY_ENV) &&
        options.skipDiagnosticsCheck !== true &&
        rendered.status !== 0
      ) {
        if (activeSeed !== undefined && emitDir !== undefined)
          runtimeState().clearSeededOutputsKeepingBuildInfo(
            emitDir,
            activeSeed.seededFiles,
          );
        return { result: { ...rendered, emittedFiles }, seedFailed: false };
      }
      const buildInfoFile =
        emitDir === undefined
          ? undefined
          : path.join(emitDir, runtimeState().BUILD_INFO_FILENAME);
      const writtenOutputs = new Set<string>();
      for (const [name, text] of Object.entries(compiled.output)) {
        const output = path.resolve(execution.projectRoot, name);
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.writeFileSync(output, text);
        if (buildInfoFile !== undefined && output === buildInfoFile) continue;
        emittedFiles.push(output);
        if (/\.(?:js|jsx|mjs|cjs|json)$/i.test(output))
          writtenOutputs.add(output);
      }
      let emittedSources = rendered.emittedSources;
      if (activeSeed !== undefined && emitDir !== undefined) {
        const listed = compiled.result.programFiles;
        if (listed === undefined || listed.length === 0) {
          return { result: { ...rendered, emittedFiles }, seedFailed: true };
        }
        const rootDir =
          options.privateEmitRootDir ??
          (typeof execution.project.compilerOptions.rootDir === "string"
            ? execution.project.compilerOptions.rootDir
            : options.pinInferredRootDir === true
              ? privateRuntimeRootDir(
                  execution.projectRoot,
                  undefined,
                  execution.project.compilerOptions.composite,
                )
              : undefined);
        const verified = runtimeState().verifyCarriedOutputs({
          emitDir,
          seed: activeSeed,
          listed,
          written: writtenOutputs,
          predictOutputs: externalEmit().predictCompiledOutputs(
            {
              compilerOptions: {
                ...execution.project.compilerOptions,
                noEmit: false,
                emitDeclarationOnly: false,
                outDir: emitDir,
                ...(rootDir === undefined ? {} : { rootDir }),
              },
            },
            path.dirname(execution.tsconfig),
          ),
          status: rendered.status,
          skipDiagnosticsCheck: options.skipDiagnosticsCheck === true,
        });
        if (!verified.ok)
          return { result: { ...rendered, emittedFiles }, seedFailed: true };
        emittedSources = {
          ...verified.carriedSources,
          ...(emittedSources ?? {}),
        };
      }
      return {
        result: { ...rendered, emittedFiles, emittedSources },
        seedFailed: false,
      };
    };
    const first = runOnce(useIncremental, seed);
    if (first.seedFailed && seed !== undefined && emitDir !== undefined) {
      runtimeState().clearSeededFiles(emitDir, seed.seededFiles);
      return runOnce(useIncremental, undefined).result;
    }
    return first.result;
  }

  /**
   * Run `tsgo` with the full emit arguments and parse `TSFILE:` lines from
   * stdout into `emittedFiles`. Internally requested TSFILE lines are stripped;
   * a user's own listEmittedFiles selection preserves its displayed listing.
   * Required provenance observes this same selected executable before and after
   * its single emitting run; unsupported or unstable relations stay unknown. A
   * watch cycle's run also answers `--listFiles`, reported as the result's
   * `programFiles` and hidden unless the user's own options list files (#1865);
   * a provenance run lists its sources anyway, and reports them when the caller
   * asked for the Program's files. A resident reply needs neither a command
   * environment nor a private incremental file (#3533).
   */
  function runTsgoBuild(
    execution: ReturnType<typeof resolveExecutionContext>,
    options: RunBuildOptions,
    args: readonly string[],
    answered?: ResidentCompileReply,
    environment = SidecarEnvironment.reader(options.env),
  ): TtscBuildResult {
    const userOptions = effectiveOptions(execution, options, environment);
    const userListedEmitted = userOptions?.("listEmittedFiles") === true;
    const traced = options.onResolutionTrace;
    // A watch cycle's emitting compiler run also answers its Program's
    // membership, so the topology does not list the project again (#1865).
    // The compiler prints `--explainFiles` in place of that list.
    const listsProgram =
      options.watchWriteIfChanged === true &&
      traced === undefined &&
      options.forceEmitProvenance !== true &&
      userOptions?.("explainFiles") !== true;
    const runtimeEmitDir =
      typeof options.isolateOutputsTo === "string"
        ? path.resolve(options.isolateOutputsTo)
        : undefined;
    const runtimeIncremental =
      options.runtimeIncrementalEmit === true &&
      runtimeEmitDir !== undefined &&
      !PassthroughFlags.forwardsTerminalTsgoFlag(options) &&
      userOptions !== null &&
      userOptions("outFile") === undefined &&
      userOptions("listEmittedFiles") !== true &&
      userOptions("explainFiles") !== true &&
      userOptions("incremental") !== false;
    const runtimeSeed = runtimeIncremental
      ? options.runtimeIncrementalSeedEmit?.()
      : undefined;
    if (runtimeIncremental && runtimeSeed === undefined)
      options.runtimeIncrementalSeedCheckOnly?.();
    const runtimeBuildInfoFile =
      runtimeIncremental && runtimeEmitDir !== undefined
        ? path.join(runtimeEmitDir, runtimeState().BUILD_INFO_FILENAME)
        : undefined;
    let privateBuildInfoFile = runtimeBuildInfoFile;
    const watchFile = options.watchBuildInfoFile;
    const incrementalArgs =
      answered === undefined &&
      watchFile !== undefined &&
      traced === undefined &&
      options.forceEmitProvenance !== true
        ? WatchIncrementalArgs.select(options, userOptions, () => {
            privateBuildInfoFile = watchFile();
            return privateBuildInfoFile;
          })
        : runtimeIncremental
          ? ["--incremental", "true"]
          : [];
    const readGuard = CompilerProjectSelection.readGuard(
      execution.compilerSelection,
      options.passthrough,
    );
    const hasTrailingReadGuard = (commandArgs: readonly string[]): boolean =>
      readGuard.length !== 0 &&
      commandArgs.length >= readGuard.length &&
      readGuard.every(
        (token, index) =>
          commandArgs[commandArgs.length - readGuard.length + index] === token,
      );
    const userListedFiles = userOptions?.("listFiles") === true;
    const run = (
      commandArgs: readonly string[],
    ): { result: TtscBuildResult; completedNormally: boolean } => {
      CompilerProjectSelection.assertCurrent(execution.compilerSelection);
      const extraArgs = [
        ...(traced !== undefined
          ? ["--traceResolution", "true"]
          : listsProgram
            ? ["--listFiles", "true"]
            : []),
        ...incrementalArgs,
      ];
      const effectiveArgs =
        extraArgs.length !== 0 && hasTrailingReadGuard(commandArgs)
          ? [
              ...commandArgs.slice(0, -readGuard.length),
              ...extraArgs,
              ...readGuard,
            ]
          : [...commandArgs, ...extraArgs];
      const res = (options.edges?.spawn ?? spawnNative)(
        execution.tsgo.binary,
        effectiveArgs,
        {
          cwd: execution.compilerSelection.compilerArgsCwd,
          additionalProjectRoots: [
            execution.projectRoot,
            path.dirname(execution.tsconfig),
          ],
          env: environment(),
          encoding: "utf8",
          // The installed compiler starts no process of its own; a custom
          // executable may be a wrapper that does.
          pipe: execution.tsgo.packageJson !== "",
        },
      );
      if (res.error) {
        throw new Error(
          "ttsc.build: failed to spawn " +
            execution.tsgo.binary +
            ": " +
            res.error.message,
        );
      }
      const output = outputText(res.stdout);
      // The trace belongs to the runtime proof, not to the build's report.
      if (traced !== undefined && res.status !== null && res.signal === null)
        traced(output, res.status);
      const listed =
        listsProgram && res.status !== null
          ? CompilerProgramFiles.split(output)
          : undefined;
      const known =
        listed === undefined
          ? undefined
          : wholeProgramFiles(execution, options, {
              files: listed.files,
              status: res.status,
              stdout: output,
            });
      const captured = {
        ...(known === undefined ? {} : { programFiles: known }),
        status: res.status ?? 1,
        stdout:
          traced !== undefined
            ? CompilerTraceObservations.withoutTrace(output)
            : listed !== undefined && !userListedFiles
              ? listed.rest
              : output,
        stderr: outputText(res.stderr),
      };
      return {
        completedNormally: res.status !== null && res.signal === null,
        result: collect(captured),
      };
    };
    // Collect structured diagnostics now, but keep captured streams in their
    // producer channels until listing/provenance and display handling finish.
    const collect = (
      captured: Parameters<typeof normalizeBuildOutput>[0],
    ): TtscBuildResult => ({
      ...normalizeBuildOutput(captured, execution.projectRoot),
      stdout: captured.stdout,
      stderr: captured.stderr,
    });
    let seedVerificationFailed = false;
    // Only an installed compiler reads options by the grammar ttsc knows; a
    // custom executable answers for its own.
    const project =
      execution.tsgo.packageJson === "" ? undefined : execution.project;
    let result =
      options.forceEmitProvenance === true
        ? externalEmit().runExternalEmitProvenance({
            args,
            binary: execution.tsgo.binary,
            project,
            listsFiles: userListedFiles,
            cwd: execution.compilerSelection.compilerArgsCwd,
            additionalProjectRoots: [
              execution.projectRoot,
              path.dirname(execution.tsconfig),
            ],
            env: environment(),
            pipe: execution.tsgo.packageJson !== "",
            reportProgramFiles: options.reportProgramFiles,
            seededEmit: runtimeSeed,
            skipDiagnosticsCheck: options.skipDiagnosticsCheck,
            onSeedVerificationFailed: () => {
              seedVerificationFailed = true;
            },
            run,
          })
        : answered !== undefined
          ? collect(residentCompileResult(options, answered))
          : run(args).result;
    if (
      seedVerificationFailed &&
      runtimeSeed !== undefined &&
      runtimeEmitDir !== undefined &&
      options.forceEmitProvenance === true
    ) {
      runtimeState().clearSeededFiles(runtimeEmitDir, runtimeSeed.seededFiles);
      result = externalEmit().runExternalEmitProvenance({
        args,
        binary: execution.tsgo.binary,
        project,
        listsFiles: userListedFiles,
        cwd: execution.compilerSelection.compilerArgsCwd,
        additionalProjectRoots: [
          execution.projectRoot,
          path.dirname(execution.tsconfig),
        ],
        env: environment(),
        pipe: execution.tsgo.packageJson !== "",
        reportProgramFiles: options.reportProgramFiles,
        skipDiagnosticsCheck: options.skipDiagnosticsCheck,
        run,
      });
    }
    if (
      options.forceEmitProvenance === true &&
      result.programFiles !== undefined
    )
      result = {
        ...result,
        programFiles: wholeProgramFiles(execution, options, {
          files: result.programFiles,
          status: result.status,
          stdout: result.stdout,
        }),
      };
    const displayed = applyEmittedFileListing(result, userListedEmitted);
    const emittedFiles =
      incrementalArgs.length !== 0
        ? WatchIncrementalArgs.filterEmittedFiles(
            displayed.emittedFiles ?? [],
            privateBuildInfoFile,
          )
        : (displayed.emittedFiles ?? []);
    const finalResult =
      emittedFiles === displayed.emittedFiles
        ? displayed
        : { ...displayed, emittedFiles };
    if (options.quiet === false) {
      // A producer's last stdout line (the tsgo statistics block ends without a
      // newline) must not swallow the summary's first marker.
      if (
        finalResult.stdout.length !== 0 &&
        !finalResult.stdout.endsWith("\n")
      ) {
        finalResult.stdout += "\n";
      }
      finalResult.stdout += verboseBuildSummary(
        execution,
        options,
        emittedFiles,
      );
    }
    return normalizeBuildOutput(finalResult, execution.projectRoot);
  }

  /**
   * Retain emitted-file metadata while displaying only user-selected listing.
   * The caller supplies the original effective option before internally added
   * reporting flags. Status, diagnostics and other producer facts are
   * preserved. The supported tsgo producer reports absolute emitted paths. When
   * listing is hidden, each of its lines leaves with its own line ending and
   * every other byte stays, so a diagnostic keeps the newline that separates it
   * from the next output (samchon/ttsc#2349).
   *
   * @evidence contracts/common.md#principled-implementation TSFILE lines establish reported emitted files, while the original effective boolean alone owns their user-visible display; internal reporting does not enable the user's option.
   * @evidence contracts/common.md#clear-and-simple-design One pure operation separates metadata collection from display and is shared by the actual direct compiler build path.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No producer status or diagnostic is replaced, and option presence is not substituted for the effective config and ordered assignment value.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains original option ownership, internally added reporting and retained producer facts.
   * @evidence contracts/portability.md#os-neutral-implementation Reported paths are interpreted with native path.resolve, not URL or inode identity. The supported tsgo TSFILE producer supplies normalized absolute paths from its Program cwd; relative malformed reports would instead use this process cwd and are not certified by that protocol. No filesystem capability or existence is queried here.
   * @evidence contracts/performance.md#efficient-algorithms Absent TSFILE markers return immediately without splitting output; otherwise one line pass extracts absolute emitted paths and optionally builds the stripped output text, with native path normalization for matched records and result property copying. Processing and transient text/path storage follow output and reported path bytes; there is no output-size ceiling here.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each completed producer result has its own bytes and requested display value; no history or shared computation is retained.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The copied result and emitted-file array transfer to the caller without retaining a process or handle.
   */
  export function applyEmittedFileListing(
    result: TtscBuildResult,
    displayListing: boolean,
  ): TtscBuildResult {
    if (!result.stdout.includes("TSFILE:")) {
      return {
        ...result,
        emittedFiles: [],
      };
    }
    const { emittedFiles, stripped } = splitEmittedFileListing(
      result.stdout,
      !displayListing,
    );
    return {
      ...result,
      emittedFiles,
      stdout:
        displayListing || emittedFiles.length === 0 ? result.stdout : stripped,
    };
  }

  /**
   * The `--verbose` summary for the direct-tsgo lane, in the shape
   * `cmd/ttsc/build.go` already prints on the native-host lane.
   *
   * Verbosity is a launcher-owned presentation concern: which lane `runBuild`
   * selects is an implementation detail the user cannot see, so a documented
   * flag must not change meaning with it.
   *
   * `sites=0` is a fact about this lane rather than a placeholder: it runs
   * without a transform-stage host, even if check-stage plugins ran earlier. An
   * emitting build with no files prints `emitted=0 files`; an analysis-only
   * build prints no emitted count.
   */
  function verboseBuildSummary(
    execution: ReturnType<typeof resolveExecutionContext>,
    options: RunBuildOptions,
    emittedFiles: readonly string[],
  ): string {
    const lines = [
      `// ttsc: tsconfig=${execution.tsconfig} cwd=${execution.cwd} sites=0 emit=${options.emit !== false}`,
    ];
    if (options.emit !== false) {
      lines.push(`// ttsc: emitted=${emittedFiles.length} files`);
      for (const file of emittedFiles) {
        lines.push(`  + ${path.relative(execution.cwd, file) || file}`);
      }
    }
    return `${lines.join("\n")}\n`;
  }

  /**
   * Run every check-stage plugin in order, short-circuiting on the first
   * non-zero exit. Aggregates diagnostics and output across all check plugins.
   * Only the actual check verb negotiates its same-generation sidecar. Fix and
   * format are effectful native verbs even though their descriptor has check
   * stage; they keep their original streams/status without a check graph.
   * Undeclared transport leaves the host's original argv and input contract
   * intact. When requested, the check stages return the workspace configs
   * alongside the consumer's result for the launcher to check separately.
   */
  function runNativeCheckPlugins(
    options: RunBuildOptions,
    execution: ReturnType<typeof resolveExecutionContext>,
    timing: BuildTiming.BuildTiming,
  ): TtscBuildResult {
    const workspace = new WorkspaceCheckReports();
    let out: TtscBuildResult = {
      diagnostics: [],
      status: 0,
      stdout: "",
      stderr: "",
    };
    const checks = execution.nativePlugins.filter(
      (plugin) => plugin.stage === "check",
    );
    if (checks.length === 0) return out;
    const pluginsJSON = NativePluginArguments.serializeNativePlugins(
      execution.nativePlugins,
    );
    const tsgoArgs = TsgoArguments.createNativeCheckTsgoArgs(
      execution,
      options,
    );
    for (const plugin of checks) {
      const args = NativePluginArguments.createNativeCheckArgs(
        execution,
        options,
        plugin,
        pluginsJSON,
      );
      if (
        args[0] === "check" &&
        plugin.capabilities?.checkIncrementalState === true
      ) {
        const incrementalDir = options.runtimeIncrementalCheckDir?.();
        if (incrementalDir !== undefined)
          args.push(`--check-incremental-dir=${incrementalDir}`);
      }
      const result = runNativeCheckWithObservations(
        plugin,
        (extraArgs) =>
          runNativePluginCommand(
            plugin,
            [...args, ...extraArgs],
            options,
            execution,
            "ttsc.check",
            timing,
            `ttsc check plugin ${plugin.name} time`,
            tsgoArgs,
          ),
        args[0],
        execution.projectRoot,
        [
          path.dirname(execution.tsconfig),
          ...systemTempOutsideProject.invocationRoot(
            options.cwd ?? process.cwd(),
          ),
        ],
        options.checkWorkspaceProjects !== undefined &&
          args.includes("--workspace-projects"),
      );
      workspace.add(result);
      out = appendBuildOutput(out, result, execution.projectRoot);
      if (out.status !== 0) break;
    }
    return workspace.finish(out, options);
  }

  /**
   * Add delegated diagnostics without making a sibling own the consumer's
   * result metadata.
   *
   * The consumer's check stages report the workspace projects they delegated;
   * the hook checks them and its output follows the consumer's, whether or not
   * the consumer failed. One-shot builds and the resident watch both finish a
   * check through this step.
   *
   * @evidence contracts/common.md#principled-implementation Delegation comes from the consumer's own check report, and the delegated status gates the build as the consumer's does.
   * @evidence contracts/common.md#clear-and-simple-design One completion step serves the one-shot pipeline and the resident watch, so both lanes append delegated output identically.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Delegated checks run after a consumer failure instead of being skipped, and keep the consumer's result metadata.
   * @evidence contracts/common.md#meaningful-documentation The paragraphs state where delegation comes from, the ordering of output and the shared lanes.
   * @evidence contracts/portability.md#os-neutral-implementation The consumer supplies the selected execution's native root for interpreting its own diagnostic paths. Configs pass through as reported. The hook owns path identity.
   * @evidence contracts/performance.md#efficient-algorithms Appending copies the two outputs once; the hook's checks are its own cost.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Reuse of delegated results belongs to the supplied hook.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The step returns a new result and retains nothing.
   */
  export function completeWorkspaceChecks(
    result: TtscBuildResult,
    consumer: TtscBuildResult,
    options: RunBuildOptions,
    tsconfig: string,
    projectRoot = path.dirname(tsconfig),
  ): TtscBuildResult {
    if (
      !consumer.workspaceConfigs?.length ||
      options.checkWorkspaceProjects === undefined
    )
      return result;
    const workspace = options.checkWorkspaceProjects(
      tsconfig,
      consumer.workspaceConfigs,
      consumer.workspaceOwner,
      { result, cwd: projectRoot },
    );
    return mergeWorkspaceCheckResult(result, workspace);
  }

  /**
   * Asynchronous counterpart to {@link completeWorkspaceChecks} for watch cycles
   * whose delegated projects run asynchronously through resident sessions.
   * Falls back to `checkWorkspaceProjects` when only a synchronous hook is
   * supplied.
   *
   * @evidence contracts/common.md#principled-implementation Delegates to `checkWorkspaceProjectsAsync` when supplied and otherwise preserves synchronous `checkWorkspaceProjects`, merging output and status identically.
   * @evidence contracts/common.md#clear-and-simple-design Shares `mergeWorkspaceCheckResult` with the synchronous step so output assembly cannot drift.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Delegated checks still run after a consumer failure and gate the final status without dropping consumer metadata.
   * @evidence contracts/common.md#meaningful-documentation Native prose identifies async hook precedence and sync fallback.
   * @evidence contracts/portability.md#os-neutral-implementation The consumer passes native config paths and its diagnostic directory to the hook, which owns path resolution.
   * @evidence contracts/performance.md#efficient-algorithms One await on the delegated hook plus one result merge; lets watch sessions keep delegated projects resident off the synchronous blocking path.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Reuse belongs to the supplied workspace watch hook.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a new merged result and retains nothing.
   */
  export async function completeWorkspaceChecksAsync(
    result: TtscBuildResult,
    consumer: TtscBuildResult,
    options: RunBuildOptions,
    tsconfig: string,
    projectRoot = path.dirname(tsconfig),
  ): Promise<TtscBuildResult> {
    if (!consumer.workspaceConfigs?.length) return result;
    if (options.checkWorkspaceProjectsAsync !== undefined) {
      const workspace = await options.checkWorkspaceProjectsAsync(
        tsconfig,
        consumer.workspaceConfigs,
        consumer.workspaceOwner,
        { result, cwd: projectRoot },
      );
      return mergeWorkspaceCheckResult(result, workspace);
    }
    return completeWorkspaceChecks(
      result,
      consumer,
      options,
      tsconfig,
      projectRoot,
    );
  }

  function mergeWorkspaceCheckResult(
    result: TtscBuildResult,
    workspace: TtscBuildResult,
  ): TtscBuildResult {
    return {
      ...result,
      diagnostics: [...result.diagnostics, ...workspace.diagnostics],
      status: result.status || workspace.status,
      stderr: result.stderr + workspace.stderr,
      stdout: result.stdout + workspace.stdout,
    };
  }

  /**
   * Ask every check-stage host that declares the `projectInputs` capability for
   * the files its rules read beyond the TypeScript Program, and merge the
   * answers into one snapshot for watch and cache invalidation.
   *
   * Launch, nonzero query results and invalid snapshots throw instead of
   * leaving a declared dependency unwatched. The selected project root must
   * agree with every contributing snapshot after filesystem identity
   * resolution. A failed host may separately name the inputs needed to repair
   * its configuration. Publish those before reporting the error, without
   * returning a reusable snapshot.
   *
   * @evidence contracts/common.md#principled-implementation Only capable check hosts are queried, their JSON and native paths are validated, and identity-based merging rejects contributions anchored at another project.
   * @evidence contracts/common.md#clear-and-simple-design Discovery owns host selection/execution while parsing and alias-preserving reconciliation remain dedicated operations.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unsupported hosts are not probed by guessed names, and invalid query output is rejected instead of silently dropping declared dependencies.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain dependency purpose, thrown query/validation failures and shared-root enforcement.
   * @evidence contracts/portability.md#os-neutral-implementation Native spawning preserves cwd/argv and the path classifier plus identity resolver distinguish valid native spelling from physical filesystem equality.
   * @evidence contracts/performance.md#efficient-algorithms Selection scans P plugins; each capable check host runs once after argv/env publication and delegated runtime probes. Complete output read/JSON/path validation and identity resolution include native capability/ancestor lookup and path-text costs. Merging indexes identities/aliases and sorts unique plus declared spellings; native duration and report bytes are not capped here.
   * @evidence contracts/performance.md#reuse-equivalent-work A single merge identity context reuses repeated path resolution across hosts; each host query remains necessary because its rules may contribute distinct effect-dependent inputs.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Snapshots and identity memoization grow with contributed path/alias bytes during synchronous discovery; the result transfers to the watch/cache caller. No process timeout or report ceiling is supplied here. Native capture/probe cleanup remains delegated and may be best effort; returning a snapshot does not certify descendant release.
   */
  export function* discoverNativeProjectInputs(
    options: RunBuildOptions,
    execution: ReturnType<typeof resolveExecutionContext>,
  ): WatchInputPublication.Sequence<ITtscProjectInputSnapshot> {
    const snapshots: ITtscProjectInputSnapshot[] = [];
    for (const plugin of execution.nativePlugins.filter(
      (candidate) =>
        candidate.stage === "check" &&
        candidate.capabilities?.projectInputs === true,
    )) {
      const res = (options.edges?.spawn ?? spawnNative)(
        plugin.binary,
        NativePluginArguments.createNativeProjectInputsArgs(execution, plugin),
        {
          additionalProjectRoots: [path.dirname(execution.tsconfig)],
          cwd: execution.projectRoot,
          env: nativePluginEnv(options.env, execution, plugin, undefined, true),
          encoding: "utf8",
        },
      );
      if (res.error) {
        throw new Error(
          `ttsc.project-inputs: failed to spawn ${plugin.binary}: ${res.error.message}`,
        );
      }
      const stdout = outputText(res.stdout).trim();
      if (res.status !== 0) {
        const detail = outputText(res.stderr).trim() || stdout;
        const failure = new Error(
          `ttsc.project-inputs: ${plugin.name ?? plugin.binary} failed${detail ? `: ${detail}` : ""}`,
        );
        const recovery = recoveryInputs(
          stdout,
          plugin,
          execution.projectRoot,
          snapshots,
        );
        if (recovery !== undefined) {
          try {
            yield options.onProjectInputs?.(recovery);
          } catch (error) {
            throw new AggregateError([failure, error], failure.message);
          }
        }
        throw failure;
      }
      const snapshot = parseProjectInputSnapshot(stdout, plugin);
      snapshots.push(snapshot);
    }
    const next = mergeProjectInputSnapshots(execution.projectRoot, snapshots);
    yield options.onProjectInputs?.(next);
    return next;
  }

  // Failure output can also be arbitrary diagnostic text. Only an explicit,
  // well-formed recovery record from this project can replace watch inputs.
  function recoveryInputs(
    stdout: string,
    plugin: ITtscLoadedNativePlugin,
    root: string,
    snapshots: readonly ITtscProjectInputSnapshot[],
  ): ITtscProjectInputSnapshot | undefined {
    if (!stdout.startsWith("{")) return undefined;
    try {
      return mergeProjectInputSnapshots(root, [
        ...snapshots,
        parseProjectInputSnapshot(stdout, plugin, "recovery"),
      ]);
    } catch {
      return undefined;
    }
  }

  /**
   * Spawn a single native plugin binary with the given args and return the
   * normalized build result. `label` is used in the thrown error message so the
   * caller's context (e.g. `"ttsc.check"` or `"ttsc.build"`) is preserved.
   *
   * Nonzero exits are results; launch failures throw. Timing records the
   * returned spawn result before its launch error is reported. Environment,
   * capture/read or other thrown failures can occur before timing is recorded;
   * the elapsed interval also includes environment preparation, not only
   * execution of the selected plugin. Transform dispatch publishes a fresh
   * private completion token and consumes its acknowledgement before returning
   * output. Other phases cannot inherit that token or certify the transform
   * host's complete diagnostic report.
   *
   * @evidence contracts/common.md#principled-implementation The selected plugin receives the composed invocation context; only an emitting watch build child receives the write-if-changed opt-in. Actual exit status/output become a normalized result while native launch errors remain thrown failures.
   * @evidence contracts/common.md#clear-and-simple-design One command boundary owns environment publication, timing and output normalization for native build and check phases.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Execution uses the loaded binary and supported protocol rather than patching its implementation or manufacturing success on launch failure.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes result failures, thrown launch failures and error/timing label attribution.
   * @evidence contracts/portability.md#os-neutral-implementation spawnNative receives executable and argv separately with native project cwd; platform-aware environment helpers publish compiler/context payloads without shell interpolation.
   * @evidence contracts/performance.md#efficient-algorithms The interval includes environment key scans, linked payload serialization and delegated runtime capability probes before plugin launch. Argv/native work, complete capture/decode, timing label formatting and diagnostic normalization follow their actual text/record sizes; one wrapper call does not bound native duration or output bytes.
   *
   * @evidence contracts/performance.md#reuse-equivalent-work Commands run independently. A translated report replaces the watch's proof for this Program, so a later failed compiler run can repeat the same list.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources Timing lines stay in the build-owned ledger and returned diagnostic/output records transfer to the caller. No timeout or output ceiling is supplied here; delegated capture cleanup is best effort and does not certify native descendant release. This wrapper stores no child handle or historical result.
   */
  export function runNativePluginCommand(
    plugin: ITtscLoadedNativePlugin,
    args: readonly string[],
    options: RunBuildOptions,
    execution: ReturnType<typeof resolveExecutionContext>,
    label: string,
    timing: BuildTiming.BuildTiming,
    timingLabel: string,
    tsgoArgs?: string,
    linkedManifest?: Parameters<typeof publishLinkedTransformPlugins>[1],
  ): TtscBuildResult {
    const startedAt = process.hrtime.bigint();
    const env = nativePluginEnv(
      options.env,
      execution,
      plugin,
      tsgoArgs,
      true,
      linkedManifest,
    );
    // A fix ends with the same complete report as a check, over the text it
    // wrote (samchon/ttsc#2486).
    const diagnosticsToken =
      label === "ttsc.build" ||
      (label === "ttsc.check" && (args[0] === "check" || args[0] === "fix"))
        ? `ttsc:diagnostics-complete:${randomUUID()}`
        : undefined;
    SidecarEnvironment.write(
      env,
      "TTSC_DIAGNOSTICS_COMPLETION_TOKEN",
      diagnosticsToken,
    );
    if (
      label === "ttsc.build" &&
      options.emit !== false &&
      options.watchWriteIfChanged === true
    ) {
      SidecarEnvironment.write(env, "TTSC_WATCH_WRITE_IF_CHANGED", "1");
    }
    // The driver writes the files of the Program it loaded for this project
    // there (driver.ProgramFilesEnv); a host that writes none leaves the watch
    // to list. The shared selector keeps it out of the user's repository when
    // TEMP points inside it (#1888). It lies in a directory whose name tells its
    // owner, so a later process removes what a killed watch left.
    const programFilesDirectory =
      options.reportProgramFiles === true &&
      (label === "ttsc.build" || label === "ttsc.check")
        ? createProjectTempDirectory(
            "ttsc-program-files-",
            execution.projectRoot,
            [path.dirname(execution.tsconfig)],
          )
        : undefined;
    const programFilesReport =
      programFilesDirectory === undefined
        ? undefined
        : path.join(programFilesDirectory, "files.txt");
    SidecarEnvironment.write(env, PROGRAM_FILES_ENV, programFilesReport);
    SidecarEnvironment.write(
      env,
      PROGRAM_FILES_CONFIG_ENV,
      programFilesReport === undefined ? undefined : execution.tsconfig,
    );
    let res: ReturnType<typeof spawnNative>;
    let programFiles: string[] | undefined;
    try {
      res = (options.edges?.spawn ?? spawnNative)(plugin.binary, args, {
        additionalProjectRoots: [path.dirname(execution.tsconfig)],
        cwd: execution.projectRoot,
        env,
        encoding: "utf8",
      });
      if (
        programFilesReport !== undefined &&
        res.status !== null &&
        res.signal === null
      )
        programFiles = readProgramFilesReport(
          programFilesReport,
          execution.tsgo.binary,
        );
    } finally {
      if (programFilesDirectory !== undefined)
        fs.rmSync(programFilesDirectory, { force: true, recursive: true });
    }
    BuildTiming.recordTiming(timing, timingLabel, startedAt);
    if (res.error) {
      throw new Error(
        `${label}: failed to spawn ${plugin.binary}: ${res.error.message}`,
      );
    }
    const captured = {
      processCompletedNormally: res.status !== null && res.signal === null,
      status: res.status ?? 1,
      stdout: outputText(res.stdout),
      stderr: outputText(res.stderr),
    };
    const result =
      diagnosticsToken === undefined
        ? captured
        : PluginFailureDiagnostics.consumeHostReport(
            captured,
            diagnosticsToken,
            {
              pid: res.pid,
              args,
              context: [
                TSGO_ARGS_ENV,
                TSGO_ARGS_CWD_ENV,
                "TTSC_SEMANTIC_CONFIG_PATH",
                "TTSC_PLUGIN_CONFIG_DIR",
                CompilationSnapshot.ENV,
                "TTSC_LINKED_PLUGINS_JSON",
              ].map((name) => SidecarEnvironment.read(env, name) ?? ""),
            },
          );
    CompilerProgramFiles.remember(options.lastProgramFile, programFiles);
    return normalizeBuildOutput(
      programFiles === undefined ? result : { ...result, programFiles },
      execution.projectRoot,
    );
  }

  /**
   * Resolve all runtime context needed for a build: cwd, tsconfig path, project
   * root, tsgo binary location, and the loaded native plugin list. Centralised
   * here so every code path in `runBuild` shares the same resolution logic.
   *
   * A supplied resolvedProject preserves the caller's lexical project identity.
   * Plugin admission, loading and watch-input callbacks inside the guarded
   * acquisition branch become setup-failure results on error. Initial project/
   * compiler resolution and final config-anchor resolution outside it may
   * throw. A synchronous call requires synchronous watch-input handlers; use
   * resolveExecutionContextAsync when registration returns a promise.
   *
   * @evidence contracts/common.md#principled-implementation One selected project supplies root, config and compiler policy; explicit resolvedProject preserves prior selection, and the guarded plugin admission/loading/watch-input callback branch is converted to a setup failure.
   * @evidence contracts/common.md#clear-and-simple-design A single context carries compiler/project/plugin selection to all phases, with plugin acquisition isolated from project and executable resolution.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Loader failures remain explicit setup failures rather than empty successful plugin selection; preserving lexical project identity avoids mixed alias assumptions without patching filesystem APIs.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs describe selected context, supplied-project meaning and the exact returned-versus-thrown failure boundary.
   * @evidence contracts/portability.md#os-neutral-implementation Native path and binary resolvers select cwd/project/executables; TTSC_CACHE_DIR uses platform-aware environment lookup and already-selected project spelling is not independently canonicalized again.
   * @evidence contracts/performance.md#efficient-algorithms Initial project resolution (unless supplied) and compiler selection precede plugin admission. Admission and loading can separately resolve entries; config bytes, module/native search, environment-name/path text and delegated source builds/capability probes remain call costs. The no-entry branch avoids loading but can invoke the supplied callback.
   * @evidence contracts/performance.md#reuse-equivalent-work The supplied project reference and returned selection records serve multiple phases without a second top-level context acquisition. They are not a frozen filesystem or deep immutable snapshot; the build/session owns their continued authority, while source-artifact reuse follows loader validity.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This returns selection metadata rather than resident child handles; persistent plugin build caches are owned by the loader, while context lifetime belongs to the build/session.
   */
  export function resolveExecutionContext(
    options: TtscCommonOptions & {
      emit?: boolean;
      onCompilerInput?: (file: string) => void;
      onWatchInputs?: TtscPluginSourceInputsHandler;
      resolvedProject?: ITtscParsedProjectConfig;
      tsconfig?: string;
    },
  ) {
    return WatchInputPublication.run(resolveExecutionContextSteps(options));
  }

  /**
   * Resolve the selected execution after its plugin watch owner completes every
   * source-baseline handoff. Rejection keeps the setup-failure policy.
   *
   * @evidence contracts/common.md#principled-implementation Awaited stepping shares project/compiler selection and the guarded acquisition branch while retaining each pre-read publication barrier.
   * @evidence contracts/common.md#clear-and-simple-design The companion delegates to the same resolution sequence as the synchronous entry.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Plugin or watch publication failure remains an explicit setup failure rather than successful empty selection.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes awaited source baselines and the existing returned setup-failure boundary.
   * @evidence contracts/portability.md#os-neutral-implementation Selected native paths, compiler executable and effective environment retain the resolution sequence's platform boundaries.
   * @evidence contracts/performance.md#efficient-algorithms Each publication is advanced once without repeating project resolution, plugin selection or source builds.
   * @evidence contracts/performance.md#reuse-equivalent-work One returned selected context serves all following phases; loader records retain their own validity conditions.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The current selection and loader generation remain retained until a handoff settles; resident children remain separately owned.
   */
  export function resolveExecutionContextAsync(
    options: Parameters<typeof resolveExecutionContext>[0],
  ): Promise<ReturnType<typeof resolveExecutionContext>> {
    return WatchInputPublication.runAsync(
      resolveExecutionContextSteps(options),
    );
  }

  /**
   * Select one execution and suspend its plugin producer at watch handoffs. The
   * no-plugin path also publishes its empty selection before returning.
   *
   * @evidence contracts/common.md#principled-implementation The existing guarded acquisition sequence yields the loader's pre-read barriers and converts thrown handoff failures into the same setup-failure result as loading errors.
   * @evidence contracts/common.md#clear-and-simple-design Selection and final context assembly remain in one sequence for both completion modes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Empty plugin selection is published explicitly; rejected acquisition never becomes successful empty admission.
   * @evidence contracts/common.md#meaningful-documentation Native prose states suspension and empty-selection behavior; the synchronous entry documents context and error ownership.
   * @evidence contracts/portability.md#os-neutral-implementation Native resolution, effective environment identity and config-anchor selection use their existing owners without changing path spellings.
   * @evidence contracts/performance.md#efficient-algorithms Initial project/compiler selection precedes optional plugin loading once; suspension does not add another discovery or source scan.
   * @evidence contracts/performance.md#reuse-equivalent-work The resolved project, opened record store and acquired plugin list stay in the same invocation across publication.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Selection metadata is build-owned and loader caches keep their existing ownership; a suspended handoff retains only the current acquisition generation here.
   */
  export function* resolveExecutionContextSteps(
    options: RunBuildOptions,
    dispatch?: "one-shot",
  ) {
    const cwd = path.resolve(options.cwd ?? process.cwd());
    const compilerSelection = CompilerProjectSelection.read(options);
    const project = compilerSelection.project;
    const tsconfig = project.path;
    const projectRoot = project.root;
    const tsgo = selectCompiler(options, projectRoot);
    let pluginSetupFailure: TtscBuildResult | undefined;
    let nativePlugins: ITtscLoadedNativePlugin[] = [];
    let pluginLoad: ReturnType<typeof loadProjectPlugins> | undefined;
    // Opened only for an invocation that loads plugins, so a project without
    // any never gains a cache directory; the load and every later native spawn
    // of this invocation prove their unchanged inputs through it (#1722, #1723).
    let identities: PluginContentIdentities.Store | undefined;
    let sharedCheck: SharedCheck | null | undefined;
    const pluginConfigDir = resolvePluginConfigDir({
      cwd,
      pluginConfigDir: options.pluginConfigDir,
    });
    const selection = (nativePlugins: ITtscLoadedNativePlugin[]) => ({
      compilerSelection,
      cwd,
      ...(options.edges === undefined ? {} : { edges: options.edges }),
      ...(identities === undefined ? {} : { identities }),
      nativePlugins,
      ...(pluginLoad === undefined ? {} : { pluginLoad }),
      pluginConfigDir,
      // Absent means the caller still needs to plan. Null records a decision
      // to keep the standalone check after inspecting the loaded plugins.
      ...(sharedCheck === undefined ? {} : { sharedCheck }),
      pluginSetupFailure,
      project,
      projectNoEmit: project.compilerOptions.noEmit === true,
      projectRoot,
      rewriteRelativeImportExtensionsForEmit:
        options.emit === true &&
        project.compilerOptions.allowImportingTsExtensions === true,
      tsgo,
      tsconfig,
    });
    try {
      if (
        compilerSelection.inspectionError === undefined &&
        hasProjectPluginEntries(
          project,
          options.plugins,
          options.pluginConfigDir,
        )
      ) {
        const cacheDir =
          options.cacheDir ??
          SidecarEnvironment.read(options.env, "TTSC_CACHE_DIR");
        const env = inheritedSidecarEnv(options.env, options.binary);
        identities = PluginContentIdentities.open({
          projectRoot,
          cacheDir,
          env,
          // A recorded runtime build orders its folders by this store.
          ordered: options.runtimeCacheDir !== undefined,
        });
        pluginLoad = yield* (
          options.edges?.plugins ??
          loadNativeHostPath().loadProjectPlugins.steps
        )({
          // A format ends after the check plugins (samchon/ttsc#2493).
          checksOnly: options.format === true,
          skipStandaloneCheck:
            dispatch === "one-shot" &&
            options.onProjectInputs === undefined &&
            options.runtimeCacheDir === undefined &&
            !options.forceEmitProvenance
              ? (plugins): boolean => {
                  const candidate = selection(plugins);
                  sharedCheck =
                    planSharedNativeCheck(
                      applyProjectNoEmit(options, candidate),
                      candidate,
                    ) ?? null;
                  return sharedCheck !== null;
                }
              : undefined,
          binary: resolveBinary({ env }) ?? "",
          cacheDir,
          cwd,
          entries: options.plugins,
          env,
          identities,
          onWatchInputs: options.onWatchInputs,
          watchReplacementLinks: true,
          pluginConfigDir: options.pluginConfigDir,
          projectRoot,
          tsconfig,
        });
        nativePlugins = pluginLoad.nativePlugins;
      } else {
        yield options.onWatchInputs?.([], undefined, {});
      }
    } catch (error) {
      pluginSetupFailure = {
        diagnostics: [],
        pluginSetupFailed: true,
        status: 2,
        stdout: "",
        stderr: `${error instanceof Error ? error.message : String(error)}\n`,
      };
    }
    return selection(nativePlugins);
  }

  /**
   * Select the compiler of the project at `projectRoot`, as it is installed, or
   * the one the caller already found there (`resolvedCompiler`). Throws the
   * resolver's error when there is none.
   *
   * @evidence contracts/common.md#principled-implementation A first selection and a watch's later one follow the same options and environment, so their answers are comparable.
   * @evidence contracts/common.md#clear-and-simple-design One place gives the resolver its directory and complete environment.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing compiler stays an error; no former one is returned.
   * @evidence contracts/common.md#meaningful-documentation The summary states the directory and the failure.
   * @evidence contracts/portability.md#os-neutral-implementation The resolver owns native paths, executable names and environment spelling.
   * @evidence contracts/performance.md#efficient-algorithms One resolution, or none for a supplied compiler. Without an explicit path the resolver reads only the compiler variable from the overrides and process.
   * @evidence contracts/performance.md#reuse-equivalent-work A supplied compiler answers for every build of its run; the watch session decides when a former answer stands.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept.
   */
  export function selectCompiler(
    options: RunBuildOptions,
    projectRoot: string,
  ): ReturnType<typeof resolveTsgo> {
    return (
      options.resolvedCompiler ??
      resolveTsgo({
        binary: options.binary,
        cwd: projectRoot,
        envOverrides: options.env,
        onCompilerInput: options.onCompilerInput,
      })
    );
  }

  /**
   * Extract `TSFILE: <path>` lines from tsgo stdout in a single pass and
   * optionally collect the remaining lines, each with its own line ending.
   */
  function splitEmittedFileListing(
    stdout: string,
    strip: boolean,
  ): { emittedFiles: string[]; stripped: string } {
    const emittedFiles: string[] = [];
    const remaining: string[] | undefined = strip ? [] : undefined;
    for (const line of stdout.split(/(?<=\n)/)) {
      if (line.startsWith("TSFILE:")) {
        const file = line.slice(7).trim();
        if (file.length !== 0) emittedFiles.push(path.resolve(file));
        continue;
      }
      remaining?.push(line);
    }
    return {
      emittedFiles,
      stripped: remaining === undefined ? stdout : remaining.join(""),
    };
  }
}

/** What a resident compiler host answered in place of a process. */
type ResidentCompileReply = NonNullable<
  Awaited<ReturnType<NonNullable<RunBuildOptions["residentCompile"]>>>
>;

/** The report path a native host writes its Program's files to. */
const PROGRAM_FILES_ENV = "TTSC_PROGRAM_FILES";

/** The project whose Program the report names. */
const PROGRAM_FILES_CONFIG_ENV = "TTSC_PROGRAM_FILES_CONFIG";

/**
 * Read a host's Program file report, one file per line, spelled as the selected
 * compiler lists it; or nothing when the host wrote none, or named a default
 * library the compiler does not have.
 */
function readProgramFilesReport(
  report: string,
  compilerBinary: string,
): string[] | undefined {
  let text: string;
  try {
    text = fs.readFileSync(report, "utf8");
  } catch {
    return undefined;
  }
  const lines = text.split(/\r?\n/).filter((line) => line.length !== 0);
  if (lines.length === 0) return undefined;
  return CompilerProgramFiles.fromHost(lines, compilerBinary)?.map((file) =>
    path.resolve(file),
  );
}
