import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { NativePluginArguments } from "../../../compiler/internal/build/NativePluginArguments";
import { isReloadDirectoryEntries } from "../../../compiler/internal/build/isReloadDirectoryEntries";
import { ensureExecutable } from "../../../compiler/internal/ensureExecutable";
import { outputText } from "../../../compiler/internal/outputText";
import { packagedLauncherPath } from "../../../compiler/internal/packagedLauncherPath";
import { createNativeProjectContextArgs } from "../../../compiler/internal/project/createNativeProjectContextArgs";
import { projectConsumerRoots } from "../../../compiler/internal/project/projectConsumerRoots";
import { readProjectConfig } from "../../../compiler/internal/project/readProjectConfig";
import { resolveBinary } from "../../../compiler/internal/resolveBinary";
import { resolveTsgo } from "../../../compiler/internal/resolveTsgo";
import { BATCH_ENV } from "../../../compiler/internal/sharedHost/BATCH_ENV";
import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { spawnNative } from "../../../compiler/internal/spawnNative";
import { E2ETrace } from "../../../internal/E2ETrace";
import { resolveNodeBinary } from "../../../internal/resolveNodeBinary";
import { HostInputObservationPhase } from "../../../plugin/internal/load/HostInputObservationPhase";
import { hashHostInputPaths } from "../../../plugin/internal/load/hashHostInputPaths";
import { loadProjectPlugins } from "../../../plugin/internal/load/loadProjectPlugins";
import { realpathHostInputPaths } from "../../../plugin/internal/load/realpathHostInputPaths";
import { PluginBuildEnvironmentWitness } from "../../../plugin/internal/source/PluginBuildEnvironmentWitness";
import type { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";
import { pluginSourceStateHolds } from "../../../plugin/internal/source/pluginSourceStateHolds";
import type { ITtscLoadedNativePlugin } from "../../../structures/internal/ITtscLoadedNativePlugin";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import type { ITtscProjectIdentity } from "../../../structures/internal/ITtscProjectIdentity";
import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";
import { resolveTtscserverBinary } from "../resolveTtscserverBinary";
import type { ILSPPluginSelectionInputs } from "./ILSPPluginSelectionInputs";
import type { LSPLaunchEdges } from "./LSPLaunchEdges";
import { LSPProjectInputDigest } from "./LSPProjectInputDigest";
import { captureLSPPluginSelectionInputs } from "./captureLSPPluginSelectionInputs";
import { fingerprintInitialLSPProjectInputSnapshot } from "./fingerprintInitialLSPProjectInputSnapshot";
import { initialLSPProjectInputSnapshotIsCurrent } from "./initialLSPProjectInputSnapshotIsCurrent";
import { materializeLSPPluginManifest } from "./materializeLSPPluginManifest";
import { needsStdio } from "./needsStdio";
import { selectStableLSPPlugins } from "./selectStableLSPPlugins";
import { witnessLSPReloadInputs } from "./witnessLSPReloadInputs";

/**
 * Drive the ttscserver native binary from a node launcher. The launcher is
 * deliberately thin: argument parsing, version banners, and help text are owned
 * by the Go binary so future flags only need to change one layer. The JS side
 * performs the Node-owned setup that depends on package resolution:
 *
 * - Resolve the platform binary,
 * - Ask that binary to interpret the complete invocation before project setup,
 * - Resolve the project TypeScript-Go binary for the native wrapper,
 * - Resolve the project config and materialize the private LSP plugin manifest,
 * - Inject the Node/ttsx helper paths used by disk-backed LSP sidecars,
 * - Inject `--stdio` for nonempty non-meta invocations,
 * - Delegate with inherited stdio and convert a reported POSIX signal to an exit
 *   status. Windows termination has no POSIX signal number.
 *
 * @evidence contracts/common.md#principled-implementation The native host's shared parser resolves the complete original invocation before project reads; its effective cwd/config/binary drive preparation while final caller argv remains intact. A discovered project hands off a selection whose inputs provably stood since before its load, or one that a repeated selection, current reload fingerprints and the unmoved state of each input the repetition does not prove confirm; native metadata dispatch skips preparation, and a failed implicit config reading hands over the files it asked for in place of plugins. Native refusal and final status or reported signal propagate, without certifying descendant completion.
 * @evidence contracts/common.md#clear-and-simple-design A private native query supplies effective launch options to Node-owned package preparation. No JavaScript flag parser competes with the Go parser; selection confirmation, snapshots and manifest transport remain private responsibilities beneath this synchronous launcher.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Bounded confirmation addresses real startup filesystem drift and fails explicitly when unstable; native process and environment APIs carry the selected plugins without foreign patching or test-specific branches.
 * @evidence contracts/common.md#meaningful-documentation The native description names setup responsibilities and platform-specific termination meaning; private context/member documentation records ownership with paragraph and tag separation following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Shared environment merge/removal resolves Windows variable aliases while POSIX names remain exact; native paths and argv avoid shell quoting, and chmod plus signal status are isolated to their supported native platforms.
 * @evidence contracts/performance.md#efficient-algorithms One native launch query parses argv and returns selected option strings before project startup. A selection whose inputs stood since before its load is loaded once (`selectStableLSPPlugins`); otherwise startup allows three confirmation attempts, each containing two plugin loads and project-input captures. Native config/source/environment/runtime observations, delegated builds/queries, manifest/argv/result bytes, fingerprint reads and sorted snapshot serialization contribute work beyond plugin counts. Transport keys deduplicate binary/context-mode queries within one capture; attempt count is not a total time or child-count bound.
 * @evidence contracts/performance.md#reuse-equivalent-work Each capture reuses one project-input snapshot per binary/context mode; plugin loader and binary owners supply validated persistent reuse, while confirmation must observe current selection rather than reuse an unchecked snapshot.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The launcher owns the synchronous native query and final host invocation and, when allocated, its manifest disposer in finally. Query output has no independent byte ceiling; the matching native host returns selected argv strings. Startup helpers own their additional native children/files; selected and confirmation maps coexist during an attempt and serialized records have no input-size ceiling here. Disposal failures remain observable and can prevent status return; abnormal interruption does not guarantee cleanup or descendant settlement.
 */
export function runTtscserver(
  argv: readonly string[] = process.argv.slice(2),
  edges: LSPLaunchEdges = NATIVE_EDGES,
): number {
  const binary = edges.binary();
  if (!binary) {
    edges.stderr.write(
      [
        `ttscserver: platform-specific binary not found (@ttsc/${process.platform}-${process.arch}).`,
        `Set TTSCSERVER_BINARY to an absolute path or reinstall ttsc with optional dependencies enabled.`,
      ].join("\n") + "\n",
    );
    return 1;
  }
  edges.prepare(binary);

  const args = needsStdio(argv) ? ["--stdio", ...argv] : [...argv];
  let execution: TtscserverEnvironment;
  try {
    const queryArgs = ["--ttsc-resolve-launch", ...args];
    const trace = E2ETrace.begin(binary, queryArgs, {}, "ttscserver");
    const query = edges.start(binary, queryArgs, {
      encoding: "utf8",
      env: edges.env,
      maxBuffer: Infinity,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    E2ETrace.result(trace, query);
    if (query.error || query.signal || query.status !== 0) {
      edges.stdout.write(query.stdout ?? "");
      edges.stderr.write(query.stderr ?? "");
      return nativeExitStatus(query, edges);
    }
    const launch = parseLaunchOptions(outputText(query.stdout));
    execution = resolveTtscserverEnv(launch, edges);
  } catch (error) {
    edges.stderr.write(`ttscserver: ${stripTtscPrefix(formatError(error))}\n`);
    return 1;
  }
  let result: ReturnType<LSPLaunchEdges["start"]>;
  try {
    const nativeArgs = [...execution.args, ...args];
    const trace = E2ETrace.begin(binary, nativeArgs, {}, "ttscserver");
    result = edges.start(binary, nativeArgs, {
      stdio: "inherit",
      env: execution.env,
      windowsHide: true,
    });
    E2ETrace.result(trace, result);
  } finally {
    execution.dispose();
  }
  return nativeExitStatus(result, edges);
}

function nativeExitStatus(
  result: ReturnType<LSPLaunchEdges["start"]>,
  edges: LSPLaunchEdges,
): number {
  if (result.error) {
    edges.stderr.write(`ttscserver: ${result.error.message}\n`);
    return 1;
  }
  if (result.signal) {
    // POSIX convention: 128 + signum so wrappers (bash, npm-script, CI)
    // can decode the signal that killed the child (130 = SIGINT, 143 =
    // SIGTERM, etc.). On Windows, `spawnSync` does not surface a signal
    // (TerminateProcess carries no signum) so this branch is POSIX-only
    // by design; Windows-killed children take the `result.status ?? 1`
    // path below.
    const signum = (os.constants.signals as Record<string, number | undefined>)[
      result.signal
    ];
    return typeof signum === "number" ? 128 + signum : 1;
  }
  return result.status ?? 1;
}

type LSPLaunchOptions = {
  lsp: boolean;
  cwd: string;
  tsconfig: string;
  tsconfigExplicit: boolean;
  tsgo: string;
};

/** Validate the private native response without interpreting caller flags. */
function parseLaunchOptions(text: string): LSPLaunchOptions {
  const value: unknown = JSON.parse(text);
  if (
    value === null ||
    typeof value !== "object" ||
    typeof (value as LSPLaunchOptions).lsp !== "boolean" ||
    typeof (value as LSPLaunchOptions).cwd !== "string" ||
    typeof (value as LSPLaunchOptions).tsconfig !== "string" ||
    typeof (value as LSPLaunchOptions).tsconfigExplicit !== "boolean" ||
    typeof (value as LSPLaunchOptions).tsgo !== "string"
  ) {
    throw new Error("native host returned malformed launch options");
  }
  return value as LSPLaunchOptions;
}

type LSPExecutionContext = {
  initialProjectInputs: ReadonlyMap<
    string,
    LSPProjectInputDigest.InitialLSPProjectInputSnapshot
  >;
  nativePlugins: readonly ITtscLoadedNativePlugin[];
  projectContext?: ITtscProjectIdentity;

  /**
   * Reported selection inputs checked by the native host; observed mismatch
   * requests session reload (`captureLSPPluginSelectionInputs`).
   */
  selectionInputs?: ILSPPluginSelectionInputs;

  /**
   * Record store the confirming plugin load opened, which proves the Node
   * runtime from metadata instead of streaming it again (#1726); absent for a
   * project without plugins, which gains no cache directory.
   */
  identities?: PluginContentIdentities.Store;

  tsgoBinary: string;
};

type TtscserverEnvironment = {
  /** Flags prepended to the native invocation, ahead of the caller's argv. */
  args: readonly string[];

  /** Release the invocation's temporary manifest transport, if allocated. */
  dispose(): void;

  /** Isolated child environment; meta-commands borrow the unchanged parent. */
  env: NodeJS.ProcessEnv;
};

const LSP_SELECTION_STABILITY_ATTEMPTS = 3;

/**
 * Build the environment for the native binary. In `--stdio` (LSP) mode the Go
 * binary needs the project tsgo binary plus any LSP-capable plugin sidecars the
 * JS loader resolved from config. Pass the manifest through a private temporary
 * file and inject canonical helper paths so the native host and every later
 * sidecar refresh use the same launch context.
 */
function resolveTtscserverEnv(
  launch: LSPLaunchOptions,
  edges: LSPLaunchEdges,
): TtscserverEnvironment {
  if (!launch.lsp) {
    // Non-LSP invocations (--version, --help) do not shell out to tsgo.
    return { args: [], dispose() {}, env: edges.env };
  }
  const context = resolveLspExecutionContext(launch, edges);
  const env = lspSidecarEnvironment(edges, {
    cwd: context.projectContext?.logicalProjectRoot ?? path.resolve(launch.cwd),
    identities: context.identities,
    pluginConfigOrigin: context.projectContext?.pluginConfigOrigin,
    tsgoBinary: context.tsgoBinary,
  });
  const lspPlugins = context.nativePlugins.filter(
    (plugin) => plugin.capabilities?.lsp === true,
  );
  const selectionInputs =
    context.selectionInputs !== undefined &&
    // A raw descriptor path always travels beside the input that led to it.
    (Object.keys(context.selectionInputs.descriptorFiles).length !== 0 ||
      context.selectionInputs.workspaceFiles !== undefined ||
      context.selectionInputs.compilerFiles !== undefined ||
      Object.keys(context.selectionInputs.sourceFiles).length !== 0)
      ? context.selectionInputs
      : undefined;
  if (lspPlugins.length === 0 && selectionInputs === undefined) {
    // No transport is needed without plugins or observed selection inputs.
    return { args: [], dispose() {}, env };
  }
  const transport = materializeLSPPluginManifest(
    {
      initialProjectInputs: Object.fromEntries(context.initialProjectInputs),
      plugins: NativePluginArguments.nativePluginEntries(context.nativePlugins),
      projectContext: context.projectContext,
      ...(selectionInputs === undefined ? {} : { selectionInputs }),
      lspPlugins: lspPlugins.map((plugin) => ({
        binary: plugin.binary,
        ...(plugin.capabilities?.projectInputs === true
          ? { initialProjectInputKey: lspPluginTransportKey(plugin) }
          : {}),
        name: plugin.name,
        projectDiagnostics: plugin.capabilities?.projectDiagnostics === true,
        projectInputs: plugin.capabilities?.projectInputs === true,
        projectContextArgs: plugin.capabilities?.projectContextArgs === true,
        stage: plugin.stage,
      })),
    },
    context.projectContext ?? path.resolve(launch.cwd),
  );
  // Deliver the manifest as an explicit flag rather than an inherited variable.
  // A native host that predates the flag rejects the invocation instead of
  // starting without the plugins this project declared, and nothing downstream
  // of the host inherits either a path to the manifest or its payload.
  return {
    args: ["--lsp-plugins-file", transport.path],
    dispose: transport.dispose,
    env,
  };
}

function lspSidecarEnvironment(
  edges: LSPLaunchEdges,
  options: {
    cwd: string;
    identities: PluginContentIdentities.Store | undefined;
    pluginConfigOrigin: string | undefined;
    tsgoBinary: string;
  },
): NodeJS.ProcessEnv {
  const env = SidecarEnvironment.merge(edges.env, {
    TTSC_TSGO_BINARY: options.tsgoBinary,
    TTSC_TTSX_BINARY:
      SidecarEnvironment.read(edges.env, "TTSC_TTSX_BINARY") ??
      packagedLauncherPath("ttsx.js"),
  });
  // A manifest of an outer server names plugins this project did not select.
  SidecarEnvironment.write(env, "TTSC_LSP_PLUGINS_JSON", undefined);
  SidecarEnvironment.write(env, "TTSC_LSP_PLUGINS_FILE", undefined);
  const node = edges.node(env, options.cwd, options.identities);
  SidecarEnvironment.write(env, BATCH_ENV, undefined);
  SidecarEnvironment.write(env, "TTSC_NODE_BINARY", node);
  SidecarEnvironment.write(
    env,
    "TTSC_NATIVE_PLUGIN_RECORD_ROOT",
    options.identities?.root,
  );
  SidecarEnvironment.write(
    env,
    "TTSC_PLUGIN_CONFIG_DIR",
    options.pluginConfigOrigin,
  );
  return env;
}

function resolveLspExecutionContext(
  launch: LSPLaunchOptions,
  edges: LSPLaunchEdges,
): LSPExecutionContext {
  const cwd = path.resolve(launch.cwd);
  const tsconfig = launch.tsconfigExplicit ? launch.tsconfig : undefined;
  const configured = SidecarEnvironment.read(
    edges.env,
    "TTSC_PLUGIN_CONFIG_DIR",
  );
  const pluginConfigOrigin = configured
    ? path.resolve(cwd, configured)
    : undefined;
  // Taken before the first read of the project, which the selection rests on.
  const directory =
    tsconfig === undefined ? cwd : path.dirname(path.resolve(cwd, tsconfig));
  const witness = witnessLSPReloadInputs(directory);
  let initialProject = tsconfig
    ? readProjectConfig({ cwd, tsconfig })
    : undefined;
  if (initialProject === undefined) {
    const read = readImplicitProject(cwd, launch, edges);
    if ("unreadable" in read) return read.unreadable;
    initialProject = read.project;
  }
  const stable = selectStableLSPPlugins({
    attempts: LSP_SELECTION_STABILITY_ATTEMPTS,
    capture: ({ compilerInputs, loaded }) =>
      captureLSPPluginSelectionInputs(
        { ...loaded, compilerInputs },
        edges.sourceHolds,
      ),
    confirms: (first, second) =>
      lspSelectionSignature(
        first.loaded.project,
        first.loaded.nativePlugins,
      ) ===
        lspSelectionSignature(
          second.loaded.project,
          second.loaded.nativePlugins,
        ) &&
      initialLSPProjectInputsEqual(first.projectInputs, second.projectInputs) &&
      unprovenInputsStand(first.settled, second.loaded) &&
      [...second.projectInputs.values()].every(
        initialLSPProjectInputSnapshotIsCurrent,
      ),
    inputs: (selection) => unprovenLSPInputs(selection),
    project: directory,
    select: () => {
      const project = initialProject ?? readProjectConfig({ cwd, tsconfig });
      initialProject = undefined;
      const loaded = loadLSPProjectPlugins(
        edges,
        project,
        cwd,
        pluginConfigOrigin,
      );
      const settled = settleHostInputs(loaded);
      const { compilerInputs, tsgoBinary } = selectLSPCompiler(
        edges,
        launch,
        loaded.project.root,
      );
      return {
        compilerInputs,
        loaded,
        settled,
        projectInputs: captureInitialLSPProjectInputs(edges, {
          identities: loaded.identities,
          nativePlugins: loaded.nativePlugins,
          pluginConfigOrigin,
          project: loaded.project,
          tsgoBinary,
        }),
        tsgoBinary,
      };
    },
    witness,
  });
  if (stable === undefined)
    throw new Error(
      `project plugin selection remained unstable across ${LSP_SELECTION_STABILITY_ATTEMPTS} bounded startup attempts`,
    );
  const { loaded, projectInputs, tsgoBinary } = stable.selection;
  return {
    initialProjectInputs: projectInputs,
    nativePlugins: loaded.nativePlugins,
    selectionInputs: stable.inputs,
    ...(loaded.identities === undefined
      ? {}
      : { identities: loaded.identities }),
    projectContext: {
      ...loaded.project.identity,
      ...(pluginConfigOrigin === undefined ? {} : { pluginConfigOrigin }),
    },
    tsgoBinary,
  };
}

/**
 * Read the config nobody named. One that cannot be read starts a session
 * without plugins, which has to hear when it can (samchon/ttsc#2834): the
 * session is handed the files the failed reading asked for.
 *
 * Their state is recorded after one failed reading and proven after the next. A
 * config corrected in between is read, instead of being recorded as the state
 * that was unreadable.
 */
function readImplicitProject(
  cwd: string,
  launch: LSPLaunchOptions,
  edges: LSPLaunchEdges,
): { project: ITtscParsedProjectConfig } | { unreadable: LSPExecutionContext } {
  let recorded: ReturnType<typeof recordHostInputs> | undefined;
  for (
    let reading = 0;
    reading <= LSP_SELECTION_STABILITY_ATTEMPTS;
    reading++
  ) {
    const asked = new Set<string>();
    try {
      return {
        project: readProjectConfig({ cwd }, undefined, undefined, (file) =>
          asked.add(file),
        ),
      };
    } catch {
      const files = [...asked];
      if (
        recorded !== undefined &&
        recorded.hostInputs.join("\0") === files.join("\0")
      ) {
        const { compilerInputs, tsgoBinary } = selectLSPCompiler(
          edges,
          launch,
          cwd,
        );
        const selectionInputs = captureLSPPluginSelectionInputs({
          ...recorded,
          compilerInputs,
        });
        if (selectionInputs !== undefined)
          return {
            unreadable: {
              initialProjectInputs: new Map(),
              nativePlugins: [],
              selectionInputs,
              tsgoBinary,
            },
          };
      }
      recorded = recordHostInputs(files);
    }
  }
  throw new Error(
    `project configuration kept changing across ${LSP_SELECTION_STABILITY_ATTEMPTS} bounded startup attempts`,
  );
}

/** The present state of files, as a plugin load records its own inputs. */
function recordHostInputs(files: readonly string[]) {
  return {
    deferredHostInputs: [],
    hostInputHashes: hashHostInputPaths(files),
    hostInputRealpaths: realpathHostInputPaths(files),
    hostInputs: files,
    pluginSources: {},
  };
}

/**
 * Select the project's compiler with the state of each installed file, and of
 * each absent place, that decided it (samchon/ttsc#2832).
 *
 * The manifests of the project and the folders above it are left out. They only
 * declare a compiler, and another one is in use once it is installed; an edit
 * of their scripts must not end the session.
 */
function selectLSPCompiler(
  edges: LSPLaunchEdges,
  launch: LSPLaunchOptions,
  cwd: string,
): {
  compilerInputs: PluginBuildEnvironmentWitness.Record;
  tsgoBinary: string;
} {
  const compilerInputs: PluginBuildEnvironmentWitness.Record = new Map();
  const declaring = new Set<string>();
  for (let directory = path.resolve(cwd); ; ) {
    declaring.add(path.join(directory, "package.json"));
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  const tsgo = edges.tsgo({
    binary: launch.tsgo,
    cwd,
    onCompilerInput: (file) => {
      if (!declaring.has(path.resolve(file)))
        PluginBuildEnvironmentWitness.add(compilerInputs, file);
    },
    resolveFrom: __filename,
  });
  return { compilerInputs, tsgoBinary: tsgo.binary };
}

type LoadedHostInputs = Pick<
  ReturnType<typeof loadProjectPlugins>,
  | "deferredHostInputs"
  | "hostInputHashes"
  | "hostInputRealpaths"
  | "hostInputs"
>;

/**
 * The host inputs a load proves nothing complete about. A load leaves out the
 * hash or the target of an input that moved while it ran, and of one whose
 * reader gave none.
 */
function unprovenHostInputs(loaded: LoadedHostInputs): string[] {
  const deferred = new Set(
    loaded.deferredHostInputs.map((file) => path.resolve(file)),
  );
  return loaded.hostInputs
    .map((file) => path.resolve(file))
    .filter(
      (file) =>
        !deferred.has(file) &&
        !(
          Object.hasOwn(loaded.hostInputHashes, file) &&
          Object.hasOwn(loaded.hostInputRealpaths, file)
        ),
    );
}

/**
 * The state of every host input right after its load: the recorded one, or the
 * present one of an input the load does not prove.
 */
function settleHostInputs(loaded: LoadedHostInputs) {
  const unproven = observeHostInputs(unprovenHostInputs(loaded));
  return {
    hashes: { ...unproven.hashes, ...loaded.hostInputHashes },
    realpaths: { ...unproven.realpaths, ...loaded.hostInputRealpaths },
  };
}

/**
 * Whether each input a confirming load does not prove is as it was right after
 * the first load. That load may have read a text which then changed
 * (samchon/ttsc#2883).
 */
function unprovenInputsStand(
  settled: ReturnType<typeof settleHostInputs>,
  confirming: LoadedHostInputs,
): boolean {
  const files = unprovenHostInputs(confirming);
  const { hashes, realpaths } = observeHostInputs(files);
  return files.every(
    (file) =>
      hashes[file] === settled.hashes[file] &&
      realpaths[file] === settled.realpaths[file],
  );
}

function observeHostInputs(files: readonly string[]) {
  const phase = HostInputObservationPhase.create();
  return {
    hashes: hashHostInputPaths(files, phase),
    realpaths: realpathHostInputPaths(files, phase),
  };
}

/**
 * The inputs of a selection its capture does not prove: the reload inputs its
 * hosts reported, and the host inputs its load left unproven.
 */
function unprovenLSPInputs({
  loaded,
  projectInputs,
}: {
  loaded: ReturnType<typeof loadProjectPlugins>;
  projectInputs: LSPExecutionContext["initialProjectInputs"];
}) {
  const snapshots = [...projectInputs.values()];
  return {
    directories: snapshots.flatMap((snapshot) =>
      (snapshot.reloadDirectories ?? []).map((location) => ({
        location,
        names: snapshot.reloadDirectoryEntries?.[location],
      })),
    ),
    files: [
      ...unprovenHostInputs(loaded),
      ...snapshots.flatMap((snapshot) => snapshot.reloadFiles ?? []),
    ],
  };
}

function loadLSPProjectPlugins(
  edges: LSPLaunchEdges,
  project: ITtscParsedProjectConfig,
  cwd: string,
  pluginConfigOrigin: string | undefined,
): ReturnType<typeof loadProjectPlugins> {
  // Loaded even for a project that declares no plugin: what selects the
  // plugins, the config chain and the manifests plugin discovery reads, is an
  // input of the session all the same, so adding a plugin later ends it.
  // A load that finds no entry returns before any build.
  return edges.plugins({
    binary: edges.helper() ?? "",
    cwd,
    pluginConfigDir: pluginConfigOrigin,
    tsconfig: project.identity.logicalConfigPath,
  });
}

function captureInitialLSPProjectInputs(
  edges: LSPLaunchEdges,
  options: {
    identities: PluginContentIdentities.Store | undefined;
    nativePlugins: readonly ITtscLoadedNativePlugin[];
    pluginConfigOrigin: string | undefined;
    project: ITtscParsedProjectConfig;
    tsgoBinary: string;
  },
): ReadonlyMap<string, LSPProjectInputDigest.InitialLSPProjectInputSnapshot> {
  const snapshots = new Map<
    string,
    LSPProjectInputDigest.InitialLSPProjectInputSnapshot
  >();
  const pluginsJSON = NativePluginArguments.serializeNativePlugins(
    options.nativePlugins,
  );
  for (const plugin of options.nativePlugins) {
    if (
      plugin.capabilities?.lsp !== true ||
      plugin.capabilities.projectInputs !== true
    ) {
      continue;
    }
    const transportKey = lspPluginTransportKey(plugin);
    if (snapshots.has(transportKey)) continue;
    const args = [
      "project-inputs",
      "--tsconfig=" + options.project.path,
      "--plugins-json=" + pluginsJSON,
      "--cwd=" + options.project.root,
    ];
    if (plugin.capabilities.projectContextArgs === true) {
      args.push(
        ...createNativeProjectContextArgs(
          options.project,
          options.pluginConfigOrigin,
        ),
      );
    }
    const env = lspSidecarEnvironment(edges, {
      cwd: options.project.root,
      identities: options.identities,
      pluginConfigOrigin: options.pluginConfigOrigin,
      tsgoBinary: options.tsgoBinary,
    });
    SidecarEnvironment.write(env, BATCH_ENV, "1");
    const result = edges.spawn(plugin.binary, args, {
      additionalProjectRoots: projectConsumerRoots(options.project.identity),
      cwd: options.project.root,
      env,
    });
    if (result.error) {
      throw new Error(
        `${plugin.name ?? plugin.binary} project-inputs failed: ${result.error.message}`,
      );
    }
    const stdout = outputText(result.stdout).trim();
    if (result.status !== 0) {
      const detail =
        outputText(result.stderr).trim() ||
        stdout ||
        (result.signal ? `stopped by ${result.signal}` : "");
      throw new Error(
        `${plugin.name ?? plugin.binary} project-inputs failed${detail ? `: ${detail}` : ""}`,
      );
    }
    snapshots.set(
      transportKey,
      fingerprintInitialLSPProjectInputSnapshot(
        parseInitialLSPProjectInputSnapshot(stdout, plugin),
      ),
    );
  }
  return snapshots;
}

function lspPluginTransportKey(plugin: ITtscLoadedNativePlugin): string {
  return (
    plugin.binary +
    "\0" +
    (plugin.capabilities?.projectContextArgs === true ? "1" : "0")
  );
}

function initialLSPProjectInputsEqual(
  left: ReadonlyMap<
    string,
    LSPProjectInputDigest.InitialLSPProjectInputSnapshot
  >,
  right: ReadonlyMap<
    string,
    LSPProjectInputDigest.InitialLSPProjectInputSnapshot
  >,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, leftSnapshot] of left) {
    const rightSnapshot = right.get(key);
    if (
      rightSnapshot === undefined ||
      initialLSPProjectInputSnapshotSignature(leftSnapshot) !==
        initialLSPProjectInputSnapshotSignature(rightSnapshot)
    ) {
      return false;
    }
  }
  return true;
}

function initialLSPProjectInputSnapshotSignature(
  snapshot: LSPProjectInputDigest.InitialLSPProjectInputSnapshot,
): string {
  const sorted = (values: readonly string[] | undefined): string[] =>
    [...(values ?? [])].sort();
  const reloadDirectories = sorted(snapshot.reloadDirectories);
  const reloadFiles = sorted(snapshot.reloadFiles);
  return JSON.stringify({
    files: sorted(snapshot.files),
    globs: sorted(snapshot.globs),
    reloadDirectories: reloadDirectories.map((directory) => [
      directory,
      snapshot.reloadDirectoryDigests[directory],
      snapshot.reloadDirectoryEntries?.[directory],
    ]),
    reloadFiles: reloadFiles.map((file) => [
      file,
      snapshot.reloadFileDigests[file],
    ]),
    root: snapshot.root,
  });
}

function parseInitialLSPProjectInputSnapshot(
  text: string,
  plugin: ITtscLoadedNativePlugin,
): ITtscProjectInputSnapshot {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${plugin.name ?? plugin.binary} project-inputs returned invalid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (
    value === null ||
    typeof value !== "object" ||
    typeof (value as ITtscProjectInputSnapshot).root !== "string" ||
    !isStringArray((value as ITtscProjectInputSnapshot).files) ||
    !isStringArray((value as ITtscProjectInputSnapshot).globs) ||
    ((value as ITtscProjectInputSnapshot).reloadFiles !== undefined &&
      !isStringArray((value as ITtscProjectInputSnapshot).reloadFiles)) ||
    ((value as ITtscProjectInputSnapshot).reloadDirectories !== undefined &&
      !isStringArray((value as ITtscProjectInputSnapshot).reloadDirectories)) ||
    !isReloadDirectoryEntries(
      (value as ITtscProjectInputSnapshot).reloadDirectoryEntries,
    )
  ) {
    throw new Error(
      `${plugin.name ?? plugin.binary} project-inputs returned a malformed snapshot`,
    );
  }
  return value as ITtscProjectInputSnapshot;
}

/** Validate contributor path lists before any native-path operation reads them. */
function isStringArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}

function lspSelectionSignature(
  project: ITtscParsedProjectConfig,
  plugins: readonly ITtscLoadedNativePlugin[],
): string {
  return JSON.stringify({
    identity: project.identity,
    plugins: plugins.map((plugin) => ({
      binary: plugin.binary,
      capabilities: plugin.capabilities,
      config: plugin.config,
      contributors: plugin.contributors,
      kind: plugin.kind,
      name: plugin.name,
      source: plugin.source,
      stage: plugin.stage,
    })),
  });
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stripTtscPrefix(message: string): string {
  return message.startsWith("ttsc: ")
    ? message.slice("ttsc: ".length)
    : message;
}

/** The installed programs, and the terminal and environment of this process. */
const NATIVE_EDGES: LSPLaunchEdges = {
  binary: resolveTtscserverBinary,
  env: process.env,
  helper: resolveBinary,
  node: resolveNodeBinary,
  plugins: loadProjectPlugins,
  prepare: ensureExecutable,
  sourceHolds: pluginSourceStateHolds,
  spawn: spawnNative,
  start: spawnSync,
  stderr: process.stderr,
  stdout: process.stdout,
  tsgo: resolveTsgo,
};
