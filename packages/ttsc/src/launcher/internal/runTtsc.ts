import fs from "node:fs";
import path from "node:path";

import { TtscCompiler } from "../../TtscCompiler";
import { runBuild } from "../../compiler/internal/build/runBuild";
import { CompilerProjectSelection } from "../../compiler/internal/project/CompilerProjectSelection";
import { readProjectConfig } from "../../compiler/internal/project/readProjectConfig";
import { resolveProjectConfig } from "../../compiler/internal/project/resolveProjectConfig";
import { runSingleFileEmit } from "../../compiler/internal/runSingleFileEmit";
import { SidecarEnvironment } from "../../compiler/internal/sharedHost/SidecarEnvironment";
import { getBoolean } from "../../flags/getBoolean";
import { getString } from "../../flags/getString";
import { parseFlags } from "../../flags/parseFlags";
import { resolveFlagSpec } from "../../flags/resolveFlagSpec";
import { cacheEntryExists } from "../../internal/cacheEntryExists";
import { installationAnswerTargets } from "../../internal/installationAnswerTargets";
import { metroSnapshotTargets } from "../../internal/metroSnapshotTargets";
import { createFilesystemPathIdentityContext } from "../../internal/pathIdentity/createFilesystemPathIdentityContext";
import { isFilesystemPathIdentityWithin } from "../../internal/pathIdentity/isFilesystemPathIdentityWithin";
import { resolveSafeCacheCleanupTargets } from "../../internal/resolveSafeCacheCleanupTargets";
import { SourceBuildCacheLayout } from "../../plugin/internal/source/SourceBuildCacheLayout";
import { legacyGlobalCacheTargets } from "../../plugin/internal/source/legacyGlobalCacheTargets";
import { resolveCleanTargets } from "../../plugin/internal/source/resolveCleanTargets";
import { resolveSourceBuildCachePaths } from "../../plugin/internal/source/resolveSourceBuildCachePaths";
import type { TtscSingleFileEmitOptions } from "../../structures/internal/TtscSingleFileEmitOptions";
import { SingleRootConfigPlacement } from "./SingleRootConfigPlacement";
import type { TtscBuildMode } from "./TtscBuildMode";
import { createWorkspaceProjectChecks } from "./createWorkspaceProjectChecks";
import { getCompilerVersionText } from "./getCompilerVersionText";
import { normalizeTtscBuildOptions } from "./normalizeTtscBuildOptions";
import { parseTtscBuildArgs } from "./parseTtscBuildArgs";
import { prepareTtscBuildMode } from "./prepareTtscBuildMode";
import { relativeToCwd } from "./relativeToCwd";
import { resolveCacheDir } from "./resolveCacheDir";
import { resolveSingleFileOutput } from "./resolveSingleFileOutput";
import { resolveRuntimeCleanTargets } from "./runtime/resolveRuntimeCleanTargets";
import { withRuntimeDirectoryLock } from "./runtime/withRuntimeDirectoryLock";
import { runWatch } from "./watch/runWatch";

/**
 * CLI entry point for `ttsc`. Dispatches argv to the appropriate lane (build,
 * check, fix, format, cache, prepare, clean, help or version) and returns an
 * exit code. Synchronous lane errors are caught here and reported to stderr; an
 * error thrown by reporting itself can still escape this entry.
 *
 * Watch setup returns before its asynchronous first build finishes. Changes
 * observed during the initial topology refresh join that first build. Signal
 * shutdown and supported Node IPC stop requests await the resident close and
 * active cycle promises before reporting the latest completed build status.
 * Their settlement is not a descendant-process or inherited-stdio drain proof.
 * Topology failure initiates cleanup, whose asynchronous failure is reported
 * separately. Cache cleanup validates its full target set against the project
 * and caller's Go cache before removal; this is not an atomic filesystem
 * transaction against concurrent path replacement.
 *
 * @param argv - Command-line arguments (defaults to `process.argv.slice(2)`).
 * @returns The selected lane's status, or `2` for an error caught by this
 *   entry.
 * @evidence contracts/common.md#principled-implementation Command and schema identities select the declared build, check, edit and cache lanes; emit tri-state and ordered passthrough values preserve compiler authority. Cleanup prevalidates the complete target population and protected physical identities before removals, without atomic replacement or rollback guarantees.
 * @evidence contracts/common.md#clear-and-simple-design One public entry owns dispatch and reporting; private argument, cleanup, single-file and watch operations isolate their distinct lifecycles while sharing the package's flag and build owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Command names and batch timing are declared CLI policy, not consumer-specific answers; completed build statuses are reported while entry exceptions map to 2 and process exit normalization remains explicit. Reuse validity belongs to maintained source-build owners rather than an assumed historical binary.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish synchronous dispatch from watch lifetime and explain cleanup authority; parameter and result descriptions are separated from acknowledgments following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Native cwd resolution and physical identities anchor reporting, cache containment and deletion; environment lookup preserves native name identity, and process/watch behavior is delegated to supported package boundaries rather than shell commands.
 * @evidence contracts/performance.md#efficient-algorithms Dispatch copies argv tails and delegates parsing, project/plugin discovery, compiler/process work, native identity queries and cache traversal/deletion; these have input-byte/path/dependency and delegated callback costs beyond token cursors. Cleanup deduplicates accepted paths; watch adds topology discovery, fingerprinting and serialized rebuild work, not a fixed total-work bound.
 * @evidence contracts/performance.md#reuse-equivalent-work A watch lifetime retains one resident check coordinator and batches notifications, including those received during startup. The root and delegated projects lease one process per multi-project check host and environment, whose Programs share parsed files. Compiler-only membership invalidates its Program while keeping execution selection. Selection changes reset it. A build's reported files avoid another listing while the watcher's membership revision holds.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Watch retains uncapped input/topology/pending-change state and callbacks across cycles. Close marks closed, removes owned timers/listeners, attempts topology cleanup, awaits resident/active settlements and then retires any pooled process the sessions left; cleanup rejection is reported, not successful backend/descendant closure certification. Returned setup status does not end this lifetime; cache target/identity/output collections are call-local and uncapped.
 */
export function runTtsc(
  argv: readonly string[] = process.argv.slice(2),
): number {
  try {
    if (argv.length === 0) {
      return runCompatibleBuild([], "build");
    }

    const [command, ...rest] = argv as [string, ...string[]];
    // A leading flag is dispatched by its schema identity, so every spelling the
    // compiler accepts (`--HELP`, `-Version`) reaches the same branch instead of
    // falling through to the build lane where nothing reads it back out.
    // `resolveFlagSpec` ignores dash-less tokens, so the bare `help` / `version`
    // subcommand words below keep their own meaning.
    const leadingFlag = resolveFlagSpec(command)?.name;
    switch (leadingFlag ?? command) {
      case "--help":
      case "help":
        printHelp();
        return 0;
      case "--version":
      case "version":
        process.stdout.write(`${getCompilerVersionText()}\n`);
        return 0;
      case "build":
        return runCompatibleBuild(rest, "build");
      case "check":
        return runCompatibleBuild(rest, "check");
      case "fix":
        return runCompatibleBuild(rest, "fix");
      case "format":
        return runCompatibleBuild(rest, "format");
      case "cache":
        return runCache(rest);
      case "clean":
        return runClean(rest);
      case "prepare":
        return runPrepare(rest);
      case "--tsconfig":
        return runCompatibleBuild(argv, "build");
      default:
        if (isBuildAlias(command)) {
          return runCompatibleBuild(argv, "build");
        }
        process.stderr.write(
          `ttsc: unknown command ${JSON.stringify(command)}\n`,
        );
        process.stderr.write(
          `ttsc: run "ttsc --help" to see supported commands\n`,
        );
        return 2;
    }
  } catch (error) {
    process.stderr.write(`${formatError(error)}\n`);
    return 2;
  }
}

/**
 * Return `true` when `command` looks like a build argument rather than a
 * subcommand name — a flag (`-p`, `--watch`, …) or a TypeScript/config file
 * path. These are forwarded to the build lane unchanged so users can write
 * `ttsc -p tsconfig.json` without an explicit `build` subcommand.
 */
function isBuildAlias(command: string): boolean {
  if (command.startsWith("-")) return true;
  return [".json", ".ts", ".tsx", ".mts", ".cts"].some((ext) =>
    command.endsWith(ext),
  );
}

function runCompatibleBuild(
  argv: readonly string[],
  mode: TtscBuildMode,
): number {
  const checkOnly = mode !== "build";
  const options = prepareTtscBuildMode(
    normalizeTtscBuildOptions(parseTtscBuildArgs(argv)),
    mode,
  );
  if (options.watch) return runWatch(options, checkOnly, (request) =>
      runSingleFile(request, runSingleFileEmit.async),
    );
  if (options.files.length !== 0) return runSingleFile(options);
  const result = runBuild({
    ...options,
    checkWorkspaceProjects: createWorkspaceProjectChecks(options),
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  return result.status;
}

function runPrepare(argv: readonly string[]): number {
  const options = parseProjectArgs(argv);
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const compiler = new TtscCompiler({
    cacheDir: options.cacheDir,
    cwd,
    tsconfig: options.tsconfig,
  });
  const prepared = compiler.prepare();
  if (prepared.length === 0) {
    const projectRoot = path.dirname(
      resolveProjectConfig({
        cwd,
        tsconfig: options.tsconfig,
      }),
    );
    process.stdout.write(
      `ttsc: no source plugins found under ${formatProjectPath(cwd, projectRoot)}\n`,
    );
    return 0;
  }
  for (const target of prepared) {
    process.stdout.write(`ttsc: prepared ${formatProjectPath(cwd, target)}\n`);
  }
  return 0;
}

function runClean(argv: readonly string[]): number {
  const options = parseProjectArgs(argv);
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const projectRoot = resolveCleanProjectRoot(cwd, options.tsconfig);
  const explicitCacheDir = options.cacheDir
    ? path.resolve(cwd, options.cacheDir)
    : undefined;
  if (explicitCacheDir !== undefined) {
    return runCleanWithContext(cwd, projectRoot, explicitCacheDir, false);
  }
  const runtimeRoot = path.join(
    resolveSourceBuildCachePaths(projectRoot).root,
    SourceBuildCacheLayout.RUNTIME_CACHE_DIRNAME,
  );
  return cacheEntryExists(runtimeRoot)
    ? withRuntimeDirectoryLock(runtimeRoot, (sustain) => {
        sustain();
        return runCleanWithContext(cwd, projectRoot, undefined, true);
      })
    : runCleanWithContext(cwd, projectRoot, undefined, false);
}

/** Resolve and remove the complete safe target set inside the runtime lock. */
function runCleanWithContext(
  cwd: string,
  projectRoot: string,
  explicitCacheDir: string | undefined,
  includeRuntime: boolean,
): number {
  // The runtime directories of runs no process still owns. A run that may
  // still be in progress keeps its own, and is reported.
  const runtime =
    includeRuntime && explicitCacheDir === undefined
      ? resolveRuntimeCleanTargets(
          resolveSourceBuildCachePaths(projectRoot).root,
        )
      : { kept: [], targets: [] };
  const targets = explicitCacheDir
    ? // Explicit `ttsc clean --cache-dir X`: the user names X as the cache to
      // remove for this command, so remove it wholesale plus the legacy
      // project-local caches.
      [
        explicitCacheDir,
        path.join(projectRoot, "node_modules", ".ttsc"),
        path.join(projectRoot, ".ttsc"),
        // ttsx keeps single-root configs below the project's config whatever
        // the cache directory is.
        ...SingleRootConfigPlacement.cleanTargets(projectRoot),
        ...installationAnswerTargets(projectRoot),
        ...metroSnapshotTargets(projectRoot),
      ]
    : // Default / TTSC_CACHE_DIR: remove only ttsc-owned subdirectories (a
      // possibly-shared root is never deleted) plus the pre-0.17 machine-global
      // cache so upgraders reclaim that disk.
      [
        ...resolveCleanTargets(projectRoot),
        ...SingleRootConfigPlacement.cleanTargets(projectRoot),
        ...installationAnswerTargets(projectRoot),
        ...metroSnapshotTargets(projectRoot),
        ...runtime.targets,
        ...legacyGlobalCacheTargets(),
      ];
  // Check the complete deletion set before removing the first directory. An
  // environment-selected TTSC_GO_CACHE_DIR and a legacy-global cache can be as
  // destructive as an explicit --cache-dir when either equals or contains the
  // project through its lexical spelling or a filesystem alias.
  const providedGoCache = SidecarEnvironment.read(
    process.env,
    "GOCACHE",
  )?.trim();
  const protectedDirectories =
    providedGoCache === undefined ||
    providedGoCache.length === 0 ||
    providedGoCache === "off"
      ? []
      : [path.resolve(projectRoot, providedGoCache)];
  // Every lane, including explicit and legacy/runtime candidates, preserves
  // the caller's Go cache even when a ttsc-owned spelling overlaps it.
  const safeTargets = resolveSafeCacheCleanupTargets(
    projectRoot,
    targets,
    {},
    protectedDirectories,
  );
  const removed: string[] = [];
  const visited = new Set<string>();
  for (const target of safeTargets) {
    if (visited.has(target.path)) continue;
    visited.add(target.path);
    if (!target.exists || !cacheEntryExists(target.path)) continue;
    fs.rmSync(target.path, { recursive: true, force: true });
    removed.push(target.requestedPath);
  }
  if (removed.length === 0 && runtime.kept.length === 0) {
    process.stdout.write(
      `ttsc: no cache directories found under ${projectRoot}\n`,
    );
  }
  for (const target of removed) {
    process.stdout.write(`ttsc: removed ${formatProjectPath(cwd, target)}\n`);
  }
  for (const directory of runtime.kept) {
    process.stdout.write(
      `ttsc: kept ${formatProjectPath(cwd, directory)}: a run that may still be in progress owns it\n`,
    );
  }
  return 0;
}

function runCache(argv: readonly string[]): number {
  const [command, ...rest] = argv as [string | undefined, ...string[]];
  const leadingFlag =
    command === undefined ? undefined : resolveFlagSpec(command)?.name;
  switch (leadingFlag ?? command) {
    case "paths":
      return runCachePaths(rest);
    case "-h":
    case "--help":
    case "help":
    case undefined:
      printCacheHelp();
      return 0;
    default:
      process.stderr.write(
        `ttsc: unknown cache command ${JSON.stringify(command)}\n`,
      );
      process.stderr.write(
        `ttsc: run "ttsc cache --help" to see supported cache commands\n`,
      );
      return 2;
  }
}

function runCachePaths(argv: readonly string[]): number {
  const options = parseCachePathsArgs(argv);
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const cacheDir = resolveCacheDir(cwd, options.cacheDir);
  const projectRoot = resolveCleanProjectRoot(cwd, options.tsconfig);
  const paths = resolveSourceBuildCachePaths(projectRoot, cacheDir);
  const identities = createFilesystemPathIdentityContext();
  const rootIdentity = identities.resolve(paths.root);
  const goIdentity = identities.resolve(paths.goBuildRoot);
  // Legacy combined roots retained for JSON compatibility. `requiredRoots`
  // identifies the compiled binaries that skip cold builds;
  // `acceleratorRoots` separately identifies the optional Go object cache.
  const cacheableRoots = [
    paths.root,
    ...(isFilesystemPathIdentityWithin(rootIdentity.key, goIdentity.key)
      ? []
      : [paths.goBuildRoot]),
  ];
  const requiredRoots = [paths.pluginRoot];
  const acceleratorRoots = [paths.goBuildRoot];
  if (options.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          cacheRoot: paths.root,
          acceleratorRoots,
          cacheableRoots,
          cwd,
          goBuildCacheRoot: paths.goBuildRoot,
          goBuildCacheSource: paths.goBuildRootSource,
          pluginCacheRoot: paths.pluginRoot,
          projectRoot,
          requiredRoots,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }
  process.stdout.write(
    [
      "ttsc source-plugin cache paths:",
      `  cache root       ${paths.root}`,
      `  plugin binaries  ${paths.pluginRoot}`,
      `  go build cache   ${paths.goBuildRoot} (${paths.goBuildRootSource})`,
      "",
      "Persist this required cache to skip cold plugin rebuilds:",
      ...requiredRoots.map((root) => `  ${root}`),
      "Optionally persist this Go object accelerator for future cache misses:",
      ...acceleratorRoots.map((root) => `  ${root}`),
      "",
    ].join("\n"),
  );
  return 0;
}

function parseCachePathsArgs(argv: readonly string[]): {
  cacheDir?: string;
  cwd?: string;
  json: boolean;
  tsconfig?: string;
} {
  const out: {
    cacheDir?: string;
    cwd?: string;
    json: boolean;
    tsconfig?: string;
  } = { json: false };
  let index = 0;
  const readValue = (flag: string, inlineValue: string | undefined): string => {
    if (inlineValue !== undefined) return inlineValue;
    const value = argv[index++];
    if (value === undefined) {
      throw new Error(`ttsc: ${flag} requires a value`);
    }
    if (value.startsWith("-")) {
      throw new Error(
        `ttsc: ${flag} requires a value (next token ${JSON.stringify(value)} starts with "-")`,
      );
    }
    return value;
  };
  while (index < argv.length) {
    const token = argv[index++]!;
    const [rawFlag, inlineValue] = splitInlineFlag(token);
    const flag = resolveFlagSpec(rawFlag);
    if (flag?.subcommands.includes("cache") !== true) {
      throw new Error(
        `ttsc: cache paths does not support ${JSON.stringify(token)}`,
      );
    }
    switch (flag.name) {
      case "--json":
        if (inlineValue !== undefined) {
          throw new Error("ttsc: --json does not take a value");
        }
        out.json = true;
        break;
      case "--cache-dir":
        out.cacheDir = readValue(flag.name, inlineValue);
        break;
      case "--cwd":
        out.cwd = readValue(flag.name, inlineValue);
        break;
      case "--tsconfig":
        out.tsconfig = readValue(flag.name, inlineValue);
        break;
      default:
        throw new Error(
          `ttsc: cache paths does not support ${JSON.stringify(token)}`,
        );
    }
  }
  return out;
}

function splitInlineFlag(token: string): [string, string | undefined] {
  if (!token.startsWith("-")) {
    return [token, undefined];
  }
  const equals = token.indexOf("=");
  return equals === -1
    ? [token, undefined]
    : [token.slice(0, equals), token.slice(equals + 1)];
}

function resolveCleanProjectRoot(cwd: string, tsconfig?: string): string {
  try {
    return path.dirname(resolveProjectConfig({ cwd, tsconfig }));
  } catch (error) {
    if (tsconfig) throw error;
    return cwd;
  }
}

function formatProjectPath(cwd: string, target: string): string {
  const relative = relativeToCwd(cwd, target);
  return !relative || isOutsideRelativePath(relative) ? target : relative;
}

function isOutsideRelativePath(relative: string): boolean {
  return (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  );
}

function parseProjectArgs(argv: readonly string[]) {
  // `prepare` and `clean` are project-shaped commands. They share the same
  // schema as the build lane; the engine forwards unknown flags as well as
  // build-only flags (e.g. `--strict`) to the launcher's passthrough list, so
  // an unknown option is not a separate error path.
  const result = parseFlags({
    argv,
    errorPrefix: "ttsc:",
    subcommand: "prepare",
  });
  return {
    cacheDir: getString(result, "--cache-dir"),
    cwd: getString(result, "--cwd"),
    tsconfig: getString(result, "--tsconfig"),
  };
}

function printHelp(): void {
  process.stdout.write(
    [
      "ttsc — standalone compiler adapter and plugin host for tsgo.",
      "",
      "Usage:",
      "  ttsc",
      "  ttsc -p tsconfig.json",
      "  ttsc --watch",
      "  ttsc --noEmit",
      "  ttsc fix",
      "  ttsc format",
      "  ttsc cache paths --json [options]",
      "  ttsc prepare [options]",
      "  ttsc clean [options]",
      "  ttsc version",
      "  ttsc --help",
      "",
      "Options:",
      "  -p, --project <file>   Resolve project settings from this tsconfig",
      "  --tsconfig <file>      Resolve project settings from this tsconfig",
      "  --cwd <dir>            Resolve project-relative paths from this directory",
      "  --emit                 Force emitted files during build",
      "  --noEmit               Force analysis-only build with no file writes",
      "  -w, --watch            Rebuild when project files change",
      "  --preserveWatchOutput  Do not clear the screen between watch rebuilds",
      "  --outDir <dir>         Override compilerOptions.outDir for this invocation",
      "  --quiet                Keep build output quiet (default)",
      "  --verbose              Print the build summary and emitted files",
      "  --binary <path>        Use an explicit tsgo binary",
      "  --cache-dir <dir>      Use this cache root for source-plugin builds",
      "  --no-plugins           Load no ttsc plugin; the installed tsgo compiles",
      "  --singleThreaded       Run TypeScript-Go single-threaded (one checker)",
      "  --checkers <n>         Type-checker pool size (default: TypeScript-Go's)",
      "",
      "  Any other flag is forwarded to tsgo as-is, so tsgo compiler options",
      "  such as --strict or --target work directly (e.g. ttsc --strict file.ts).",
      "",
      "Plugin contract:",
      "  ttsc reads compilerOptions.plugins from tsconfig.json.",
      "  Plugin modules are descriptors for ordered native transformer backends.",
      "  JS transformOutput/transformSource functions are not part of the public contract.",
      "",
      "Subcommands:",
      "  ttsc build [options]       Same project build lane as `ttsc [options]`.",
      "  ttsc check [options]       Same as `ttsc --noEmit [options]`.",
      "  ttsc fix [options]         Apply check-plugin lint + format edits, then run `ttsc check`.",
      "  ttsc format [options]      Apply check-plugin format-class edits only (write-only, no type check).",
      "  ttsc cache paths --json    Print source-plugin and Go build cache paths for CI.",
      "  ttsc prepare [options]     Build configured source-plugin binaries into cache.",
      "  ttsc clean [options]       Delete source-plugin cache directories.",
    ].join("\n"),
  );
  process.stdout.write("\n");
}

function printCacheHelp(): void {
  process.stdout.write(
    [
      "ttsc cache commands.",
      "",
      "Usage:",
      "  ttsc cache paths --json [options]",
      "",
      "Options:",
      "  --json                Print paths as JSON",
      "  -p, --project <file>  Resolve project settings from this tsconfig",
      "  --tsconfig <file>     Resolve project settings from this tsconfig",
      "  --cwd <dir>           Resolve project-relative paths from this directory",
      "  --cache-dir <dir>     Use this cache root for source-plugin builds",
    ].join("\n"),
  );
  process.stdout.write("\n");
}

/**
 * Adapt one normalized CLI request to its selected private producer and public
 * copy. The existing selection owns config and original argument anchoring; the
 * full request retains cache, reporting and watch callbacks. Only the private
 * helper writes the selected public file. Success presentation follows that
 * completed copy and describes public emission, without private products or a
 * fabricated transform-site count. Watch supplies quiet true itself. The async
 * watch executor awaits input publication before building; ordinary CLI calls
 * keep their synchronous return contract and share output planning.
 */
function runSingleFile(
  options: ReturnType<typeof parseTtscBuildArgs> &
    Pick<
      TtscSingleFileEmitOptions,
      "onProgramFiles" | "onProjectInputs" | "onWatchInputs"
    >,
): number;
function runSingleFile(
  options: ReturnType<typeof parseTtscBuildArgs> &
    Pick<
      TtscSingleFileEmitOptions,
      "onProgramFiles" | "onProjectInputs" | "onWatchInputs"
    >,
  execute: typeof runSingleFileEmit.async,
): Promise<number>;
function runSingleFile(
  options: ReturnType<typeof parseTtscBuildArgs> &
    Pick<
      TtscSingleFileEmitOptions,
      "onProgramFiles" | "onProjectInputs" | "onWatchInputs"
    >,
  execute:
    | typeof runSingleFileEmit
    | typeof runSingleFileEmit.async = runSingleFileEmit,
): number | Promise<number> {
  if (options.files.length !== 1) {
    throw new Error(
      "ttsc: single-file mode currently accepts exactly one input file",
    );
  }
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const file = path.resolve(cwd, options.files[0]!);
  const selection = CompilerProjectSelection.read({ ...options, cwd, file });
  const project = selection.project;
  const emit = options.emit ?? project.compilerOptions.noEmit !== true;
  const out = emit
    ? resolveSingleFileOutput(
        {
          cliOutDir: options.outDir,
          cwd,
          file,
          passthrough: options.passthrough,
          tsconfig: options.tsconfig,
        },
        project,
      )
    : undefined;
  const result = execute({ ...options, cwd, file, out }, selection);
  const report = (): number => {
    if (options.quiet === false) {
      process.stdout.write(
        `// ttsc: tsconfig=${project.path} cwd=${cwd} emit=${emit}\n`,
      );
      if (out !== undefined) {
        process.stdout.write(`// ttsc: emitted=1 files\n`);
        process.stdout.write(`  + ${relativeToCwd(cwd, out) || out}\n`);
      }
    }
    if (out !== undefined) {
      process.stdout.write(
        `${relativeToCwd(cwd, out) || path.basename(out)}\n`,
      );
    }
    return 0;
  };
  return typeof result === "string" ? report() : result.then(report);
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
