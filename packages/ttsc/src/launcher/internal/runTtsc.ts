import type os from "node:os";
import path from "node:path";

import { runBuild } from "../../compiler/internal/build/runBuild";
import { isOutsideRelativePath } from "../../compiler/internal/isOutsideRelativePath";
import { CompilerProjectSelection } from "../../compiler/internal/project/CompilerProjectSelection";
import { resolveProjectConfig } from "../../compiler/internal/project/resolveProjectConfig";
import { getBoolean } from "../../flags/getBoolean";
import { getString } from "../../flags/getString";
import { parseFlags } from "../../flags/parseFlags";
import { readCompilerOptionOccurrence } from "../../flags/readCompilerOptionOccurrence";
import { resolveFlagSpec } from "../../flags/resolveFlagSpec";
import { createFilesystemPathIdentityContext } from "../../internal/pathIdentity/createFilesystemPathIdentityContext";
import { isFilesystemPathIdentityWithin } from "../../internal/pathIdentity/isFilesystemPathIdentityWithin";
import { resolveSourceBuildCachePaths } from "../../plugin/internal/source/resolveSourceBuildCachePaths";
import type { TtscSingleFileEmitOptions } from "../../structures/internal/TtscSingleFileEmitOptions";
import type { TtscBuildMode } from "./TtscBuildMode";
import { createWorkspaceProjectChecks } from "./createWorkspaceProjectChecks";
import { getCompilerVersionText } from "./getCompilerVersionText";
import { normalizeTtscBuildOptions } from "./normalizeTtscBuildOptions";
import { parseTtscBuildArgs } from "./parseTtscBuildArgs";
import { prepareTtscBuildMode } from "./prepareTtscBuildMode";
import { relativeToCwd } from "./relativeToCwd";
import { resolveCacheDir } from "./resolveCacheDir";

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
 * @param host - Streams of the reports, and the environment and directories the
 *   `cache`, `clean` and `prepare` commands read; those of the process by
 *   default. A build always reads the process's environment, and a watch
 *   reports its cycles to the process.
 * @returns The selected lane's status, or `2` for an error caught by this
 *   entry.
 * @evidence contracts/common.md#principled-implementation Command and schema identities select the declared build, check, edit and cache lanes; emit tri-state and ordered passthrough values preserve compiler authority. Cleanup prevalidates the complete target population and protected physical identities before removals, without atomic replacement or rollback guarantees.
 * @evidence contracts/common.md#clear-and-simple-design One public entry owns dispatch and reporting; private argument, cleanup, single-file and watch operations isolate their distinct lifecycles while sharing the package's flag and build owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Command names and batch timing are declared CLI policy, not consumer-specific answers; completed build statuses are reported while entry exceptions map to 2 and process exit normalization remains explicit. Reuse validity belongs to maintained source-build owners rather than an assumed historical binary.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish synchronous dispatch from watch lifetime and explain cleanup authority; parameter and result descriptions are separated from acknowledgments following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Native cwd resolution and physical identities anchor reporting, cache containment and deletion; environment lookup preserves native name identity, and process/watch behavior is delegated to supported package boundaries rather than shell commands.
 * @evidence contracts/performance.md#efficient-algorithms Dispatch reads the command names and slices operands only for explicit commands that parse them. Implicit builds pass the original arguments to the parser for its snapshot. Cleanup and positional emit helpers load only on demand. Project discovery, compiler work, identity queries and cleanup depend on input size and paths. Cleanup deduplicates accepted paths. Watch adds topology discovery, fingerprinting and serialized rebuilds.
 * @evidence contracts/performance.md#reuse-equivalent-work A watch lifetime retains one resident check coordinator and batches notifications, including those received during startup. The root and delegated projects lease one process per multi-project check host and environment, whose Programs share parsed files. Compiler-only membership invalidates its Program while keeping execution selection. Selection changes reset it. A build's reported files avoid another listing while the watcher's membership revision holds.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Watch retains uncapped input/topology/pending-change state and callbacks across cycles. Close marks closed, removes owned timers/listeners, attempts topology cleanup, awaits resident/active settlements and then retires any pooled process the sessions left; cleanup rejection is reported, not successful backend/descendant closure certification. Returned setup status does not end this lifetime; cache target/identity/output collections are call-local and uncapped.
 */
export function runTtsc(
  argv: readonly string[] = process.argv.slice(2),
  host: ICommandHost = process,
): number {
  const output: IOutput = host;
  try {
    if (argv.length === 0) {
      return runCompatibleBuild([], "build", output);
    }

    // Leave the tail to the selected command. An implicit build needs the
    // entire array and a terminal command needs only its name (#3379).
    const command = argv[0]!;
    // A leading flag is dispatched by its schema identity, so every spelling the
    // compiler accepts (`--HELP`, `-Version`) reaches the same branch instead of
    // falling through to the build lane where nothing reads it back out.
    // `resolveFlagSpec` ignores dash-less tokens, so the bare `help` / `version`
    // subcommand words below keep their own meaning.
    const name = resolveFlagSpec(command)?.name ?? command;
    switch (name) {
      case "--help":
      case "help":
        printHelp(output);
        return 0;
      case "--version":
      case "version":
        output.stdout.write(`${getCompilerVersionText()}\n`);
        return 0;
      case "build":
      case "check":
      case "fix":
      case "format":
        return runCompatibleBuild(argv.slice(1), name, output);
      case "cache":
        return runCache(argv, host);
      case "clean":
        return runClean(argv.slice(1), host);
      case "prepare":
        return runPrepare(argv.slice(1), host);
      case "--tsconfig":
        return runCompatibleBuild(argv, "build", output);
      default:
        if (isBuildAlias(command)) {
          return runCompatibleBuild(argv, "build", output);
        }
        output.stderr.write(
          `ttsc: unknown command ${JSON.stringify(command)}\n`,
        );
        output.stderr.write(
          `ttsc: run "ttsc --help" to see supported commands\n`,
        );
        return 2;
    }
  } catch (error) {
    output.stderr.write(`${formatError(error)}\n`);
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
  output: IOutput,
): number {
  const checkOnly = mode !== "build";
  const parsed = parseTtscBuildArgs(argv);
  if (parsed.help) return runTtsc(["--help"], output);
  const options = prepareTtscBuildMode(normalizeTtscBuildOptions(parsed), mode);
  if (options.watch) {
    const watch: typeof import("./watch/runWatch") = require("./watch/runWatch");
    return watch.runWatch(options, checkOnly, (request) =>
      runSingleFile(request, output, true),
    );
  }
  if (options.files.length !== 0) return runSingleFile(options, output);
  const result = runBuild({
    ...options,
    checkWorkspaceProjects: createWorkspaceProjectChecks(options),
  });
  if (result.stdout) output.stdout.write(result.stdout);
  if (result.stderr) output.stderr.write(result.stderr);
  return result.status;
}

function runPrepare(argv: readonly string[], output: ICommandHost): number {
  const options = parseProjectArgs("prepare", argv);
  if (options.terminal !== undefined)
    return runTtsc([options.terminal], output);
  const cwd = path.resolve(options.cwd ?? process.cwd());
  // The public compiler imports the plugin builder. A plain project build
  // defers that chain until it discovers a native host (samchon/ttsc#3101).
  const api: typeof import("../../TtscCompiler") = require("../../TtscCompiler");
  const compiler = new api.TtscCompiler({
    // A plugin is built for the compiler that a build with this option uses.
    binary: options.binary,
    cacheDir: options.cacheDir,
    cwd,
    env: output.environment,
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
    output.stdout.write(
      `ttsc: no source plugins found under ${formatProjectPath(cwd, projectRoot)}\n`,
    );
    return 0;
  }
  for (const target of prepared) {
    output.stdout.write(`ttsc: prepared ${formatProjectPath(cwd, target)}\n`);
  }
  return 0;
}

function runClean(argv: readonly string[], output: ICommandHost): number {
  const { directories, environment = process.env } = output;
  const options = parseProjectArgs("clean", argv);
  if (options.terminal !== undefined)
    return runTtsc([options.terminal], output);
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const projectRoot = resolveCleanProjectRoot(cwd, options.tsconfig);
  const cleanup: typeof import("../../internal/cleanCompilerCaches") = require("../../internal/cleanCompilerCaches");
  const legacy: typeof import("../../plugin/internal/source/legacyGlobalCacheTargets") = require("../../plugin/internal/source/legacyGlobalCacheTargets");
  const bundler: typeof import("../../internal/unpluginState") = require("../../internal/unpluginState");
  const { kept, removed } = cleanup.cleanCompilerCaches({
    projectRoot,
    cacheDir: options.cacheDir
      ? path.resolve(cwd, options.cacheDir)
      : undefined,
    env: environment,
    // Someone who upgraded gets the disk of the pre-0.17 machine-global cache
    // back.
    others: () => legacy.legacyGlobalCacheTargets(environment, directories),
    userDirectory:
      directories &&
      ((root) =>
        bundler.unpluginState.userDirectory(root, [directories.tmpdir()])),
  });
  if (removed.length === 0 && kept.length === 0) {
    output.stdout.write(
      `ttsc: no cache directories found under ${projectRoot}\n`,
    );
  }
  for (const target of removed) {
    output.stdout.write(`ttsc: removed ${formatProjectPath(cwd, target)}\n`);
  }
  for (const directory of kept) {
    output.stdout.write(
      `ttsc: kept ${formatProjectPath(cwd, directory)}: a run that may still be in progress owns it\n`,
    );
  }
  return 0;
}

function runCache(argv: readonly string[], output: ICommandHost): number {
  const command = argv[1];
  const leadingFlag =
    command === undefined ? undefined : resolveFlagSpec(command)?.name;
  switch (leadingFlag ?? command) {
    case "paths":
      return runCachePaths(argv.slice(2), output);
    case "-h":
    case "--help":
    case "help":
    case undefined:
      printCacheHelp(output);
      return 0;
    default:
      output.stderr.write(
        `ttsc: unknown cache command ${JSON.stringify(command)}\n`,
      );
      output.stderr.write(
        `ttsc: run "ttsc cache --help" to see supported cache commands\n`,
      );
      return 2;
  }
}

function runCachePaths(argv: readonly string[], output: ICommandHost): number {
  const options = parseCachePathsArgs(argv);
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const cacheDir = resolveCacheDir(cwd, options.cacheDir);
  const projectRoot = resolveCleanProjectRoot(cwd, options.tsconfig);
  const paths = resolveSourceBuildCachePaths(
    projectRoot,
    cacheDir,
    output.environment,
  );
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
    output.stdout.write(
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
  output.stdout.write(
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

/**
 * Read the options of `prepare` or `clean`, or the `--help` or `--version` that
 * replaces the command.
 *
 * Both commands accept the flags of a build, such as `--strict`, and ignore
 * them. They start no compiler, so nobody else would report a token that no
 * build knows either. A mistyped `--cache-dir` must not delete the default
 * caches (samchon/ttsc#3637).
 */
function parseProjectArgs(
  command: "prepare" | "clean",
  argv: readonly string[],
) {
  const result = parseFlags({
    argv,
    errorPrefix: "ttsc:",
    subcommand: command,
  });
  const refuse = (token: string): never => {
    throw new Error(
      `ttsc: ${command} does not support ${JSON.stringify(token)}`,
    );
  };
  let terminal: "--help" | "--version" | undefined;
  for (let index = 0; index < result.passthrough.length; ) {
    const token = result.passthrough[index]!;
    const [name, inline] = splitInlineFlag(token);
    const { booleanValue, option, width } =
      inline === undefined
        ? readCompilerOptionOccurrence(result.passthrough, index)
        : readCompilerOptionOccurrence([name], 0);
    index += width;
    if (option !== undefined) {
      if (booleanValue !== true || inline === "false") continue;
      if (option.name === "help") terminal ??= "--help";
      if (option.name === "version") terminal ??= "--version";
      continue;
    }
    const flag = resolveFlagSpec(name);
    if (
      token !== "" &&
      !(flag?.kind === "boolean" && flag.subcommands.includes("build"))
    )
      refuse(token);
  }
  for (const token of result.positional) refuse(token);
  return {
    terminal,
    binary: getString(result, "--binary"),
    cacheDir: getString(result, "--cache-dir"),
    cwd: getString(result, "--cwd"),
    tsconfig: getString(result, "--tsconfig"),
  };
}

function printHelp(output: IOutput): void {
  output.stdout.write(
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
      "  prepare and clean refuse options and arguments that no build knows.",
    ].join("\n"),
  );
  output.stdout.write("\n");
}

function printCacheHelp(output: IOutput): void {
  output.stdout.write(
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
  output.stdout.write("\n");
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
  output: IOutput,
): number;
function runSingleFile(
  options: ReturnType<typeof parseTtscBuildArgs> &
    Pick<
      TtscSingleFileEmitOptions,
      "onProgramFiles" | "onProjectInputs" | "onWatchInputs"
    >,
  output: IOutput,
  watch: true,
): Promise<number>;
function runSingleFile(
  options: ReturnType<typeof parseTtscBuildArgs> &
    Pick<
      TtscSingleFileEmitOptions,
      "onProgramFiles" | "onProjectInputs" | "onWatchInputs"
    >,
  output: IOutput,
  watch = false,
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
  const emit =
    CompilerProjectSelection.fileEmit(selection, options.emit) === "copy";
  // The emitter reaches the runtime bundle through its ownership index.
  // A project build and a project watch never need that index (#3308).
  const {
    runSingleFileEmit,
  }: typeof import("../../compiler/internal/runSingleFileEmit") = require("../../compiler/internal/runSingleFileEmit");
  const execute = watch ? runSingleFileEmit.async : runSingleFileEmit;
  let out: string | undefined;
  if (emit) {
    const outputPath: typeof import("./resolveSingleFileOutput") = require("./resolveSingleFileOutput");
    out = outputPath.resolveSingleFileOutput(
      {
        cliOutDir: options.outDir,
        cwd,
        file,
        tsconfig: options.tsconfig,
      },
      project,
      selection.assignments,
    );
  }
  const result = execute({ ...options, cwd, file, out }, selection);
  const report = (): number => {
    if (options.quiet === false) {
      output.stdout.write(
        `// ttsc: tsconfig=${project.path} cwd=${cwd} emit=${emit}\n`,
      );
      if (out !== undefined) {
        output.stdout.write(`// ttsc: emitted=1 files\n`);
        output.stdout.write(`  + ${relativeToCwd(cwd, out) || out}\n`);
      }
    }
    if (out !== undefined) {
      output.stdout.write(`${relativeToCwd(cwd, out) || path.basename(out)}\n`);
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

/** Where a command writes its reports. */
interface IOutput {
  stderr: { write(text: string): unknown };
  stdout: { write(text: string): unknown };
}

/** What a command takes from the machine. The process supplies what is absent. */
interface ICommandHost extends IOutput {
  /** The environment that selects caches and the tools of `prepare`. */
  environment?: NodeJS.ProcessEnv;

  /**
   * The account's directories, where earlier releases kept their caches and the
   * bundler adapters keep the state of the user.
   */
  directories?: Pick<typeof os, "homedir" | "tmpdir">;
}
