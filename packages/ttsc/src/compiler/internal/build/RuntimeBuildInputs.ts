import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { resolveNodeBinary } from "../../../internal/resolveNodeBinary";
import { runtimeExecutableIdentity } from "../../../internal/runtimeExecutableIdentity";
import { RuntimeFilesystem } from "../../../launcher/internal/runtime/RuntimeFilesystem";
import { CompilerLine } from "../../../plugin/internal/source/CompilerLine";
import type { CompilerTarget } from "../../../plugin/internal/source/CompilerTarget";
import { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";
import type { ITtscCompilerTransformation } from "../../../structures/ITtscCompilerTransformation";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import { CompilerArgumentsInspection } from "../CompilerArgumentsInspection";
import { readJsoncFile } from "../project/readJsoncFile";
import { SidecarEnvironment } from "../sharedHost/SidecarEnvironment";
import { spawnNative } from "../spawnNative";
import type { BuildExecution } from "./BuildExecution";
import { CompilerTraceObservations } from "./CompilerTraceObservations";
import { PassthroughFlags } from "./PassthroughFlags";
import type { RunBuildOptions } from "./RunBuildOptions";
import { RuntimeBuildCache } from "./RuntimeBuildCache";
import { RuntimeBuildExplanation } from "./RuntimeBuildExplanation";
import { RuntimeInputContents } from "./RuntimeInputContents";
import { RuntimeInputProof } from "./RuntimeInputProof";
import { TsgoArguments } from "./TsgoArguments";
import { loadNativeHostPath } from "./loadNativeHostPath";
import { runtimeBuildEnvironment } from "./runtimeBuildEnvironment";

/**
 * Name a runtime build by its request and prove it by the questions its own
 * compiler asked. The identity holds the executables, arguments, environment
 * and plugins of a request. The replay asks the disk again what the producer
 * recorded, so added roots and changed resolution candidates refuse the build
 * without a guessed project boundary. Neither starts a compiler
 * (samchon/ttsc#2858).
 *
 * Native plugin and descriptor observations add their independently replayed
 * input closure. Descriptor discovery can take different cold and warm paths;
 * its recorded reads belong to result admission, while the resolved native
 * execution belongs to the identity. Custom compiler overrides require the
 * physical identity of the installed package compiler; wrappers with
 * undisclosed external inputs stay fresh.
 *
 * @evidence contracts/common.md#principled-implementation The actual producer records its own reads, listings and misses; replaying them covers source membership and package scopes, with separate native producer proof for checks.
 * @evidence contracts/common.md#clear-and-simple-design One factory supplies the identity, the replay, generation-owned descriptor proof and result admission to the runtime document store without changing normal build dispatch.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Incomplete descriptors, unsupported effectful compiler modes, unproved native producers and custom compilers without package authority use the existing fresh build rather than weakening diagnostics or substituting a compiler.
 * @evidence contracts/common.md#meaningful-documentation Native prose separates what names a build from what proves it and describes independent plugin observations.
 * @evidence contracts/portability.md#os-neutral-implementation The selected executable receives native argv and cwd; recorded paths keep their lexical and physical native spellings without OS-wide case folding.
 * @evidence contracts/performance.md#efficient-algorithms An identity proves executables and declared host inputs under their own owners, and a replay asks each recorded question once. The content owner reuses each file's hash under its own separable unchanged witness and reads only the files that moved. Neither starts a process.
 * @evidence contracts/performance.md#reuse-equivalent-work A completed emit may be reused only for an equal identity, a replay that holds and currently valid native witnesses; unsupported proof falls back to compilation.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Trace text and path/hash records are call-local, with source/report bytes unbounded by this factory; the document store owns persistent byte limits and retention.
 */
export namespace RuntimeBuildInputs {
  /**
   * Construct the proof owners for one private runtime request, which asks for
   * emit provenance. Program-mutating transform hosts need their declared
   * emit-input sidecar. Check hosts need their declared observation protocol
   * and complete descriptor discovery; a build without plugins traces its own
   * compile. Custom selections are reusable only when they name that same
   * package-backed compiler. A private record needs only native predicates from
   * a covered graph. The caller keeps the fresh graph for this run.
   *
   * @evidence contracts/common.md#principled-implementation Eligibility requires a private emitting request with provenance, complete descriptor selection and supported check witnesses; the replay after a build brackets what its compiler read, and result admission requires complete emitted-source ownership.
   * @evidence contracts/common.md#clear-and-simple-design Identity names the request, record conservatively merges original descriptor observations into the fresh generation, and admission with the replay checks its complete proof. Missing or conflicting declarations stay unavailable.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Native transforms without complete emit observations and arbitrary external-code or profiling modes decline reuse rather than inventing input completeness. Custom compiler overrides need matching installed package identity, including inherited dependency hints; the original build remains the fallback.
   * @evidence contracts/common.md#meaningful-documentation Native prose states current producer support and private-runtime scope, including why fresh transformation remains necessary.
   * @evidence contracts/portability.md#os-neutral-implementation Tracing uses the original working directory and argv. File observations bracket native reads. SidecarEnvironment.merge folds Windows names before the exact runtime prefix check, preserving distinct POSIX names (#3002).
   * @evidence contracts/performance.md#efficient-algorithms An identity costs executable proofs and one observation per declared host input. The graph coverage pass also selects native predicates for storage. A hit therefore visits only those graph entries alongside the separate compiler replay. A file whose proof moved adds its own byte hashing. Only a build marked for it, or one with a language of its own, traces in a compiler run apart from its emit.
   * @evidence contracts/performance.md#reuse-equivalent-work Equal identities retain compiler arguments, versions, resolved native plugins and the environment variables their processes read (runtimeBuildEnvironment), never the whole environment unless a host left its reads undeclared. Descriptor reads are validated currently and recorded with the fresh result for later admission, so discovery-cache temperature changes no execution key; the replay, graph and host witnesses separately gate reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The resolved context and closures belong to one build; each content session closes with its replay or record, with no resident process or historical map retained.
   */
  export function create(
    options: RunBuildOptions,
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
  ):
    | {
        identity: () => string | undefined;
        /** Native transforms consume incremental checks but no emit seed. */
        incremental: true | "check";
        storable: (result: TtscBuildResult) => boolean;
        admit: (result: TtscBuildResult, emitDir: string) => boolean;
        record: (result: TtscBuildResult) => TtscBuildResult;
        beforeBuild: () =>
          | ((output: string, status: number) => void)
          | undefined;
        parked: () => unknown;
        recordSteps: (
          fresh: TtscBuildResult,
        ) => Generator<void, TtscBuildResult>;
        replaySteps: (
          result: TtscBuildResult,
          emitDir: string,
          first?: readonly string[],
        ) => Generator<void, string | undefined>;
        recordParked: (
          fresh: TtscBuildResult,
          state: unknown,
        ) => TtscBuildResult;
        replay: (
          result: TtscBuildResult,
          emitDir: string,
          first?: readonly string[],
        ) => string | undefined;
        environmentValue: (name: string) => string | undefined;
      }
    | undefined {
    const refuse = (reason: string, detail?: string): undefined => {
      if (
        options.runtimeCacheDir !== undefined ||
        options.bundleRuntimeOutputs === true
      )
        RuntimeBuildExplanation.report({
          outcome: "ineligible",
          project: execution.tsconfig,
          reason,
          ...(detail === undefined ? {} : { detail }),
        });
      return undefined;
    };
    if (
      options.runtimeCacheDir === undefined ||
      typeof options.isolateOutputsTo !== "string" ||
      options.emit !== true ||
      options.forceEmitProvenance !== true ||
      options.format === true ||
      execution.pluginSetupFailure !== undefined ||
      execution.compilerSelection.inspectionError !== undefined ||
      PassthroughFlags.forwardsTerminalTsgoFlag(options)
    )
      return refuse(
        options.runtimeCacheDir === undefined
          ? "persistence-disabled"
          : execution.pluginSetupFailure !== undefined
            ? "plugin-setup-failed"
            : execution.compilerSelection.inspectionError !== undefined
              ? "compiler-selection-unavailable"
              : "unsupported-runtime-request",
      );
    const loaded = execution.pluginLoad;
    // Forced runtime provenance selects the native transform host directly.
    // A check-only host can still reach compiler snapshot emit (#3330).
    let incremental: true | "check" = true;
    const unsupported = execution.nativePlugins.find((plugin) => {
      if (plugin.stage === "transform") incremental = "check";
      return plugin.stage === "check"
        ? plugin.capabilities?.checkObservations !== true
        : plugin.capabilities?.emitObservations !== true;
    });
    if (unsupported !== undefined) {
      RuntimeBuildExplanation.report({
        outcome: "ineligible",
        project: execution.tsconfig,
        plugin: unsupported.name ?? unsupported.binary,
        stage: unsupported.stage,
        reason:
          unsupported.stage === "check"
            ? "missing-check-observations"
            : "missing-emit-observations",
      });
      return undefined;
    }
    if (
      loaded !== undefined &&
      (!loaded.discoveryInputsComplete ||
        !loaded.descriptorReadsDeclared ||
        loaded.observationsComplete === false ||
        loaded.workspaceReplayRequired === true)
    ) {
      RuntimeBuildExplanation.report({
        outcome: "ineligible",
        project: execution.tsconfig,
        reason: !loaded.discoveryInputsComplete
          ? "incomplete-plugin-discovery"
          : !loaded.descriptorReadsDeclared
            ? "undeclared-descriptor-inputs"
            : loaded.workspaceReplayRequired === true
              ? "plugin-workspace-replay-required"
              : "incomplete-descriptor-observations",
      });
      return undefined;
    }
    if (loaded !== undefined) {
      const deferred = new Set(loaded.deferredHostInputs);
      const unproven = loaded.hostInputs.find(
        (file) =>
          !deferred.has(file) &&
          (!Object.hasOwn(loaded.hostInputHashes, file) ||
            !Object.hasOwn(loaded.hostInputRealpaths, file)),
      );
      if (unproven !== undefined)
        return refuse("descriptor-input-proof-unavailable", unproven);
    }
    // A wrapper can have undisclosed inputs. Reject it before preparing the
    // compiler arguments and environment for a proof we cannot use (#3494).
    if (execution.tsgo.packageJson === "")
      return refuse("custom-compiler-without-package-authority");
    const emitDir = options.isolateOutputsTo;
    const args = TsgoArguments.createTsgoBuildArgs(execution, options, {
      listEmittedFiles: false,
    });
    const env = SidecarEnvironment.merge(process.env, options.env);
    // Merge has already selected each Windows spelling and removed the prototype.
    const environmentValue = (name: string): string | undefined =>
      env[process.platform === "win32" ? name.toUpperCase() : name];
    const identities =
      execution.identities ??
      PluginContentIdentities.open({
        projectRoot: execution.projectRoot,
        cacheDir: path.dirname(options.runtimeCacheDir),
        env,
        ordered: true,
      });
    if (identities === undefined)
      return refuse("content-identity-store-unavailable");
    // The compiler's library lies beside its executable, and every project of
    // the store selects from it.
    let library: string | undefined;
    try {
      library = path.dirname(nativeRealpath(execution.tsgo.binary));
    } catch {
      /* Its files keep each project's own record. */
    }
    const openContents = (
      stamped?: boolean | ReadonlyMap<bigint, bigint>,
      inPlace?: ReadonlyMap<string, string>,
    ): RuntimeInputContents.Session =>
      RuntimeInputContents.open(
        execution.tsconfig,
        identities,
        RuntimeInputProof.textCodec,
        stamped,
        library,
        inPlace,
      );
    let inspected: ReturnType<typeof CompilerArgumentsInspection.inspect>;
    try {
      inspected = CompilerArgumentsInspection.inspect(
        args,
        execution.compilerSelection.compilerArgsCwd,
      );
    } catch {
      return refuse("compiler-arguments-unavailable");
    }
    if (
      inspected.args.some((arg) =>
        /^--?(?:runExternalCode|generateTrace|generateCpuProfile|pprofDir|diagnostics|extendedDiagnostics|traceResolution|explainFiles|listFiles|listEmittedFiles|build|watch)(?:=|$)/i.test(
          arg,
        ),
      )
    )
      return refuse("effectful-compiler-options");
    // A compiler told a language writes its trace in it too. The emitting run
    // keeps that language for its diagnostics, so another run traces.
    const localized = inspected.args.some((arg) => /^--?locale$/i.test(arg));
    // Declared in a config of the chain, these select work a stored result
    // cannot stand for: external code, or reports and traces written beside it.
    // Project `references` alone do not build referenced projects outside
    // `--build` (already refused above); the replay observes referenced
    // configs and inputs directly.
    // The options come from the bytes the project was resolved from. Each
    // config is also an input of the stored build, so one that moved since
    // refuses the proof there (samchon/ttsc#2456).
    const declaresUnsupportedConfiguration = (): boolean =>
      execution.project.configPaths.some((config) => {
        const declared = (execution.project.configFiles?.get(config) ??
          readJsoncFile(config)) as {
          compilerOptions?: Record<string, unknown>;
        };
        return [
          "runExternalCode",
          "generateTrace",
          "generateCpuProfile",
          "pprofDir",
          "diagnostics",
          "extendedDiagnostics",
          "traceResolution",
          "explainFiles",
          "listFiles",
          "listEmittedFiles",
        ].some((name) => declared.compilerOptions?.[name]);
      });
    // A native host that has not declared its environment reads may read any
    // variable with os.Getenv, so a project using one is keyed by the complete
    // environment, as every project was. Hosts that declare them, and projects
    // without plugins, are keyed by what their processes read
    // (samchon/ttsc#1852). `TTSC_TSGO_BINARY` can only name the installed
    // compiler here, which the identity holds by content, and every host gets
    // the resolved path in it. A run started by a ttsx program inherits it and
    // a direct run does not (samchon/ttsc#2201).
    const keyed = SidecarEnvironment.merge(env, {
      TTSC_TSGO_BINARY: undefined,
    });
    const environment = (): unknown =>
      execution.nativePlugins.every(
        (plugin) => plugin.capabilities?.environmentInputs === true,
      )
        ? runtimeBuildEnvironment(keyed)
        : crypto
            .createHash("sha256")
            .update(
              JSON.stringify(
                Object.entries(keyed)
                  .filter(
                    ([key, value]) =>
                      value !== undefined && !key.startsWith("TTSX_RUNTIME_"),
                  )
                  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
              ),
            )
            .digest("hex");
    const privately = (arg: string): string =>
      arg === emitDir || arg.startsWith(emitDir + path.sep)
        ? "<private-output>" + arg.slice(emitDir.length)
        : arg;
    const identifyProducer = (binary: string, node: string | undefined) =>
      runtimeExecutableIdentity(
        binary,
        identities,
        binary === execution.tsgo.binary || binary === node,
      );
    // A stored result is proven by replaying the filesystem questions its
    // compiler asked, so finding and proving it runs no compiler and reads no
    // unchanged file, with plugins or without (samchon/ttsc#1852). With native
    // plugins the emitting producer is one of ttsc's own hosts, which reports
    // those questions itself. Without plugins the user's tsc compiles, and the
    // same questions come from the trace of that emitting run itself
    // (CompilerTraceObservations), not from a second compiler run
    // (samchon/ttsc#1859), unless a clock or a language asks for one; the
    // replay after the build brackets it.

    // The declared host inputs the last identity observed. The cache admits a
    // result right after it, so admission compares the result's recorded
    // witnesses with these instead of observing each input a second time
    // within the same proof (samchon/ttsc#1852).
    let hostObservations = new Map<
      string,
      readonly [string | null, string | null]
    >();
    const observeHostInput = (file: string) => {
      const observed = RuntimeInputProof.observeHostInput(file);
      hostObservations.set(file, observed);
      return observed;
    };
    let traced:
      | Record<string, ITtscCompilerTransformation.IInputObservation>
      | undefined;
    // The projections of the manifests `traced` read, taken with it.
    let tracedManifests: Record<string, string> | undefined;
    // The identity of this request, once taken; it names the marker that sends
    // a build whose inputs cannot be bracketed by the clock to trace first.
    let identified: string | undefined;
    // The emitting run's own resolution trace, hashed when its result is
    // published rather than before the program starts.
    let tracedOutput: string | undefined;
    // The folders that run read in, as they lay when it ended.
    let tracedFolders: ReadonlyMap<string, string> | undefined;
    // A build whose inputs cannot all be bracketed by a clock reference traces
    // before its compile instead; this marker, named by its identity, says so.
    const pretraceMarker = (): string | undefined =>
      identified === undefined
        ? undefined
        : path.join(
            options.runtimeCacheDir!,
            `pretrace-${crypto.createHash("sha256").update(identified).digest("hex")}`,
          );
    const observeTrace = (
      output: string,
      stamped: boolean | ReadonlyMap<bigint, bigint>,
      inPlace?: ReadonlyMap<string, string>,
    ): void => {
      const steps = observeTraceSteps(output, stamped, inPlace);
      while (steps.next().done !== true);
    };
    // Bounded steps, so a launcher records a build while its program runs.
    function* observeTraceSteps(
      output: string,
      stamped: boolean | ReadonlyMap<bigint, bigint>,
      inPlace?: ReadonlyMap<string, string>,
    ): Generator<void, void> {
      const contents = openContents(stamped, inPlace);
      const manifests: Record<string, string> = {};
      try {
        traced = yield* CompilerTraceObservations.observeSteps({
          output,
          configPaths: execution.project.configPaths,
          rootSelection: execution.project.rootSelection,
          configFiles: execution.project.configFiles,
          configInputs: execution.project.configInputs ?? [],
          compilerArgs: inspected.args,
          contents,
          manifests,
          manifestLine: pinnedCompilerLine(execution.tsgo.version),
        });
        tracedManifests = traced === undefined ? undefined : manifests;
      } catch (error) {
        traced = undefined;
        tracedManifests = undefined;
        const marker = pretraceMarker();
        // The marker shares the publications' store, which no build may have
        // created yet, and the system cache's guard (samchon/ttsc#1944).
        if (
          error instanceof RuntimeInputContents.UnsettledInput &&
          error.unreferenced &&
          marker !== undefined
        )
          RuntimeBuildCache.markPretrace(
            marker,
            options.canChangeRuntimeBuild,
            execution.tsconfig,
          );
      } finally {
        // Only an observation that reached its end witnessed the whole
        // population the compile read.
        contents.close(traced !== undefined);
      }
    }
    const identity = (): string | undefined => {
      hostObservations = new Map();
      try {
        if (environmentValue("TTSC_PLUGIN_DESCRIPTOR_LOAD") === "1")
          return refuse("descriptor-bootstrap");
        const node =
          execution.nativePlugins.length === 0
            ? undefined
            : resolveNodeBinary(env, execution.projectRoot, identities);
        if (execution.nativePlugins.length !== 0 && node === undefined)
          return refuse("node-executable-proof-unavailable");
        // Plugins are keyed by bytes and modes; the compiler and Node also
        // retain their physical object identities.
        const compiler = [
          ...new Set([
            execution.tsgo.binary,
            ...execution.nativePlugins.map((plugin) => plugin.binary),
            ...(node === undefined ? [] : [node]),
          ]),
        ].map((binary) => identifyProducer(binary, node));
        if (compiler.some((identity) => identity === undefined))
          return refuse("compiler-or-plugin-executable-proof-unavailable");
        for (const [directory, state] of Object.entries(
          loaded?.pluginSources ?? {},
        ))
          if (
            RuntimeFilesystem.realpathWitness(directory) !== directory ||
            !loadNativeHostPath().pluginSourceStateHolds(directory, state, {
              projectRoot: execution.projectRoot,
              readEnvironment: options.edges?.goEnvironment,
            })
          )
            return refuse("plugin-source-proof-changed");
        if (declaresUnsupportedConfiguration())
          return refuse("unsupported-effective-configuration");
        for (const [file, expected] of Object.entries(
          loaded?.hostInputHashes ?? {},
        ).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
          const [physical, hash] = observeHostInput(file);
          if (
            hash !== expected ||
            physical !== loaded?.hostInputRealpaths[file]
          )
            return refuse("descriptor-host-input-changed");
        }
        const responses: [string, string][] = [];
        for (const [file, before] of inspected.observations) {
          if (CompilerArgumentsInspection.observeInputFile(file) !== before)
            return refuse("compiler-argument-input-changed");
          responses.push([file, (JSON.parse(before) as string[])[2]!]);
        }
        // Only private destination values are normalized. The relative layout
        // remains in the identity because source maps are output-relative.
        return (identified = JSON.stringify({
          // Earlier traces omitted sibling directory identities (#3551).
          format: 12,
          version: identities.version,
          compiler,
          args: inspected.args.map(privately),
          responses,
          environment: environment(),
          project: execution.tsconfig,
          cwd: execution.compilerSelection.compilerArgsCwd,
          layout: path.relative(emitDir, execution.projectRoot),
          unchecked: options.skipDiagnosticsCheck === true,
          plugins: execution.nativePlugins,
          pluginSources: loaded?.pluginSources,
        }));
      } catch {
        return refuse("build-identity-failed");
      }
    };
    const beforeBuild = ():
      | ((output: string, status: number) => void)
      | undefined => {
      traced = undefined;
      tracedOutput = undefined;
      tracedFolders = undefined;
      if (execution.nativePlugins.length !== 0) return undefined;
      const marker = pretraceMarker();
      if (!localized && (marker === undefined || !fs.existsSync(marker))) {
        // The emitting run traces its own resolution. The trace is kept and
        // its files are hashed when the result is published, after the program
        // has started; each must have stopped changing before the store
        // opened, ahead of the compile, and one that cannot be shown to have
        // marks this build to trace beforehand instead. Force any
        // temporary-volume reference now, before the compile runs, so parked
        // and post-compile proofs compare against pre-compile stamps.
        PluginContentIdentities.ensureTemporaryReference(identities);
        const absent = CompilerTraceObservations.absentManifests(
          execution.project.configPaths,
        );
        return (output, status) => {
          if (status !== 0) return;
          tracedOutput = output;
          // The program starts after this and may write beside its sources.
          tracedFolders = CompilerTraceObservations.foldersInPlace(
            output,
            execution.project.configPaths,
            identities.references,
            absent,
          );
        };
      }
      // An input of this build lives where no clock reference shows its bytes
      // predate the compile, such as another volume, or the request names a
      // language for its diagnostics. Its resolution is traced and hashed
      // before the compile, and the replay after the compile brackets it. The
      // trace is read in English, and the last `--locale` counts.
      try {
        const result = spawnNative(
          execution.tsgo.binary,
          [
            ...args,
            "--listFilesOnly",
            "true",
            "--listEmittedFiles",
            "false",
            "--traceResolution",
            "true",
            "--locale",
            "en",
          ],
          {
            cwd: execution.compilerSelection.compilerArgsCwd,
            additionalProjectRoots: [
              execution.projectRoot,
              path.dirname(execution.tsconfig),
            ],
            env,
            pipe: true,
          },
        );
        if (
          result.error === undefined &&
          result.status === 0 &&
          result.signal === null
        )
          observeTrace(String(result.stdout), false);
      } catch {
        traced = undefined;
      }
      return undefined;
    };
    const parked = (): unknown => ({
      trace: tracedOutput,
      references: [...identities.references].map(([device, stamp]) => [
        String(device),
        String(stamp),
      ]),
      folders: [...(tracedFolders ?? [])],
      observations: traced,
      manifests: tracedManifests,
    });
    const recordParked = (
      fresh: TtscBuildResult,
      state: unknown,
    ): TtscBuildResult => {
      traced = undefined;
      tracedManifests = undefined;
      tracedOutput = undefined;
      tracedFolders = undefined;
      const parked = state as {
        trace?: unknown;
        references?: unknown;
        folders?: unknown;
        observations?: unknown;
        manifests?: unknown;
      } | null;
      if (typeof parked?.trace === "string" && Array.isArray(parked.references))
        // Hashed now, in another process, against the clock references the
        // parking build minted before its compile.
        observeTrace(
          parked.trace,
          new Map(
            (parked.references as [string, string][]).map(([device, stamp]) => [
              BigInt(device),
              BigInt(stamp),
            ]),
          ),
          Array.isArray(parked.folders)
            ? new Map(parked.folders as [string, string][])
            : undefined,
        );
      else if (
        parked?.observations !== null &&
        typeof parked?.observations === "object" &&
        !Array.isArray(parked.observations)
      ) {
        traced = parked.observations as Record<
          string,
          ITtscCompilerTransformation.IInputObservation
        >;
        tracedManifests = parkedManifests(parked.manifests);
      }
      return record(fresh);
    };
    const replay = (
      result: TtscBuildResult,
      produced: string,
      first?: readonly string[],
    ): string | undefined => {
      if (result.compilerObservations === undefined) return "";
      const contents = openContents();
      try {
        return RuntimeInputProof.replay(
          result.compilerObservations,
          produced,
          contents,
          first,
          result.manifestProjections,
        );
      } finally {
        contents.close();
      }
    };
    function* replaySteps(
      result: TtscBuildResult,
      produced: string,
      first?: readonly string[],
    ): Generator<void, string | undefined> {
      if (result.compilerObservations === undefined) return "";
      const contents = openContents();
      try {
        return yield* RuntimeInputProof.replaySteps(
          result.compilerObservations,
          produced,
          contents,
          first,
          result.manifestProjections,
        );
      } finally {
        contents.close();
      }
    }
    function record(fresh: TtscBuildResult): TtscBuildResult {
      const steps = recordSteps(fresh);
      for (;;) {
        const next = steps.next();
        if (next.done === true) return next.value;
      }
    }
    function* recordSteps(
      fresh: TtscBuildResult,
    ): Generator<void, TtscBuildResult> {
      // The plugin-free producer's own trace stands for its reads once the
      // replay after it holds. It is hashed now, at publication, against
      // the clock references minted before its compile.
      if (tracedOutput !== undefined) {
        const output = tracedOutput;
        const folders = tracedFolders;
        tracedOutput = undefined;
        tracedFolders = undefined;
        yield* observeTraceSteps(output, true, folders);
      }
      const result =
        traced === undefined || fresh.compilerObservations !== undefined
          ? fresh
          : {
              ...fresh,
              compilerObservations: traced,
              ...(tracedManifests === undefined ||
              Object.keys(tracedManifests).length === 0
                ? {}
                : { manifestProjections: tracedManifests }),
            };
      traced = undefined;
      tracedManifests = undefined;
      // Replay takes compiler questions from the combined report. Confirm
      // this covers the graph once, before storing it (#3290).
      const graph = replayGraph(result, execution.projectRoot);
      if (graph === false) return { ...result, observationsComplete: false };
      if (loaded === undefined)
        return graph === result.graph ? result : { ...result, graph };
      // Evaluation-time reads differ between a cold typed configuration and
      // its validated cached answer. Preserve their original proof with the
      // result instead of making discovery-cache temperature a program key.
      const deferred = new Set(loaded.deferredHostInputs);
      const populations = [
        result,
        {
          ...loaded,
          // Forwarded config paths have not been read by the descriptor.
          // Their consuming native generation supplies any required proof.
          hostInputs: loaded.hostInputs.filter((file) => !deferred.has(file)),
        },
      ];
      const hostInputs = [
        ...new Set(
          populations.flatMap((owner) => [
            ...(owner.hostInputs ?? []),
            ...Object.keys(owner.hostInputHashes ?? {}),
            ...Object.keys(owner.hostInputRealpaths ?? {}),
          ]),
        ),
      ].sort();
      const merge = (key: "hostInputHashes" | "hostInputRealpaths") => {
        const witnesses: Record<string, string | null> = {};
        const unavailable = new Set<string>();
        for (const owner of populations) {
          for (const file of owner.hostInputs ?? [])
            if (!Object.hasOwn(owner[key] ?? {}, file)) unavailable.add(file);
          for (const [file, value] of Object.entries(owner[key] ?? {})) {
            if (Object.hasOwn(witnesses, file) && witnesses[file] !== value)
              unavailable.add(file);
            witnesses[file] = value;
          }
        }
        for (const file of unavailable) delete witnesses[file];
        return witnesses;
      };
      return {
        ...result,
        ...(graph === undefined ? {} : { graph }),
        hostInputs,
        hostInputHashes: merge("hostInputHashes"),
        hostInputRealpaths: merge("hostInputRealpaths"),
        ...(loaded.observationsComplete === false
          ? { observationsComplete: false as const }
          : {}),
      };
    }
    return {
      identity,
      incremental,
      beforeBuild,
      parked,
      recordParked,
      replay,
      replaySteps,
      record,
      recordSteps,
      // A plugin's declared environment reads are not part of the identity,
      // which is taken before any build reports them; the store names its
      // document by their values instead (RuntimeBuildCache, #1870).
      environmentValue,
      // A checked build is kept only when it passed. An emit-only build that
      // completed normally is kept with its status and diagnostics, because
      // its JavaScript is served whatever they say (samchon/ttsc#2159).
      storable: (result) =>
        result.status === 0 ||
        (options.skipDiagnosticsCheck === true &&
          result.processCompletedNormally === true &&
          (!result.checkFailed ||
            (result.typeScriptDiagnosticsReported === true &&
              result.compilerObservations !== undefined &&
              result.observationsComplete !== false))),
      admit: (result, emitDir) => {
        if (
          (result.status !== 0 &&
            (options.skipDiagnosticsCheck !== true ||
              result.processCompletedNormally !== true)) ||
          (!result.checkFailed && result.emittedSources === undefined) ||
          Object.keys(result.emittedSourceProofFailures ?? {}).length !== 0 ||
          !Object.values(result.emittedSources ?? {}).every(
            (sources) =>
              Array.isArray(sources) &&
              sources.length > 0 &&
              sources.every(
                (source) =>
                  typeof source === "string" && path.isAbsolute(source),
              ),
          )
        ) {
          RuntimeBuildExplanation.report({
            outcome: "rejected",
            project: execution.tsconfig,
            reason: "emit-ownership-unavailable",
          });
          return false;
        }
        if (
          execution.nativePlugins.length !== 0 &&
          result.graph?.inputObservations === undefined
        ) {
          RuntimeBuildExplanation.report({
            outcome: "rejected",
            project: execution.tsconfig,
            reason: "native-input-graph-unavailable",
          });
          return false;
        }
        // The plugins of this build would run under env, so a recorded
        // environment read must still hold there.
        const accepted = RuntimeInputProof.holds(
          result,
          execution.projectRoot,
          emitDir,
          environmentValue,
          // The replay that follows admission validates this population whole.
          result.compilerObservations !== undefined,
          hostObservations,
        );
        if (!accepted)
          RuntimeBuildExplanation.report({
            outcome: "rejected",
            project: execution.tsconfig,
            reason:
              result.observationsComplete === false
                ? "producer-observations-incomplete"
                : Object.keys(result.graph?.inputProofFailures ?? {}).length !==
                    0
                  ? "producer-input-proof-failure"
                  : "producer-input-observations-changed",
          });
        return accepted;
      },
    };
  }

  /**
   * Check coverage and select the graph questions a private runtime hit asks
   * (#3293). Only native predicates have an independent replay. No launcher
   * follows reference edges. Keep the full graph on the fresh result. Return
   * false for uncovered answers, including legacy-only entries. A missing input
   * map must stay missing, since a native host owes one.
   */
  function replayGraph(
    result: TtscBuildResult,
    root: string,
  ): TtscBuildResult["graph"] | false {
    const { graph, compilerObservations: compiler } = result;
    if (graph === undefined || compiler === undefined) return graph;
    const inputs = graph.inputObservations;
    for (const name of Object.keys(graph.inputHashes ?? {}))
      if (inputs === undefined || !Object.hasOwn(inputs, name)) return false;
    for (const name of Object.keys(graph.inputRealpaths ?? {}))
      if (inputs === undefined || !Object.hasOwn(inputs, name)) return false;
    if (inputs === undefined) return graph;
    const native: NonNullable<typeof inputs> = Object.create(null);
    for (const name of Object.keys(inputs)) {
      const input = inputs[name]!;
      const answer = compiler[path.resolve(root, name)];
      for (const field of Object.keys(input) as (keyof typeof input)[]) {
        if (field === "nativePredicates") continue;
        if (!isDeepStrictEqual(input[field], answer?.[field])) return false;
      }
      if (input.nativePredicates !== undefined)
        native[name] = { nativePredicates: input.nativePredicates };
    }
    return {
      edges: {},
      globals: [],
      configs: [],
      inputObservations: native,
      inputProofFailures: graph.inputProofFailures,
    };
  }

  /**
   * The line of an installed compiler `version` whose manifest decoder a
   * compiler target pins, or `undefined` for a custom executable, an unreadable
   * version or a line newer than every target, whose decoder no target pins.
   */
  function pinnedCompilerLine(
    version: string,
  ): CompilerTarget.Line | undefined {
    const { line, newer } = CompilerLine.of(version);
    return !newer &&
      version
        .trim()
        .replace(/^Version\s+/, "")
        .startsWith(`${line}.`)
      ? line
      : undefined;
  }

  /**
   * The manifest projections a parked build carried, or `undefined` when its
   * state holds none in their shape, so its manifests' whole text alone stands
   * for them.
   */
  function parkedManifests(value: unknown): Record<string, string> | undefined {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return undefined;
    const entries = Object.entries(value);
    return entries.every(([, projection]) => typeof projection === "string")
      ? Object.fromEntries(entries)
      : undefined;
  }
}
