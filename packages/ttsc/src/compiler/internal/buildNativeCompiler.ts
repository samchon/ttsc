import fs from "node:fs";
import path from "node:path";

import { ConfigJsonText } from "../../internal/ConfigJsonText";
import { CompilerTarget } from "../../plugin/internal/source/CompilerTarget";
import { SourcePluginWorkspace } from "../../plugin/internal/source/SourcePluginWorkspace";
import { buildSourcePlugin } from "../../plugin/internal/source/buildSourcePlugin";
import { ttscBuildLabel } from "../../plugin/internal/source/ttscBuildLabel";
import { SidecarEnvironment } from "./sharedHost/SidecarEnvironment";

/**
 * Build (or retrieve from cache) the native ttsc compiler host binary used by
 * the in-memory API compilation paths (`compileProjectInMemory`,
 * `transformProjectInMemory`).
 *
 * The host is the `cmd/ttsc` Go entrypoint compiled with `buildSourcePlugin`
 * with the TypeScript 7.1 bridges and public shim facades. A declared
 * `TTSC_TSGO_SOURCE` selects the project's compiler module for those bridges.
 * The cache key incorporates the build label of the running ttsc, which a patch
 * of its JavaScript moves (#2707), and the full `go.mod` contents as
 * supplemental cache tokens. Actual source and selected toolchain identity are
 * established by the owning builder; metadata labels alone do not certify every
 * toolchain upgrade.
 *
 * @param options The project, its environment and the installed package.
 * @param build Builds the host from the request this function composes.
 * @returns Absolute path to the compiled host executable.
 * @evidence contracts/common.md#principled-implementation The source-plugin artifact owner builds cmd/ttsc against the selected line and its configured compiler source. It keys the overlay content, with the package version and module text as supplemental inputs.
 * @evidence contracts/common.md#clear-and-simple-design This adapter supplies the host source, cache anchor and version tokens while buildSourcePlugin owns compilation, locking and artifact admission.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Version read fallbacks label unavailable metadata; they do not replace the owning builder's actual source/environment proof or synthesize a binary path.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies the compiler consumers and version-token inputs; separated option members distinguish project cache base, optional override and package source root.
 * @evidence contracts/performance.md#efficient-algorithms The adapter reads and parses package JSON and reads full module text on each call, with costs proportional to those bytes plus native path/I/O costs. Delegated source/environment fingerprinting, cache admission and any Go compilation remain part of this call; this adapter does not measure or bound their duration.
 * @evidence contracts/performance.md#reuse-equivalent-work The owning builder controls compiled-host reuse using source/environment identity and artifact admission. This adapter contributes package-version and full module-text tokens to that identity; fallback tokens do not independently prove equivalence and metadata reads are repeated per call.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The artifact builder owns lock, process and persistent cache lifetimes; this adapter returns the resulting path without acquiring an independent handle or history.
 *
 * @evidence contracts/portability.md#os-neutral-implementation Node path joining selects the package source directory and the owning builder selects native executable/toolchain behavior; no shell command or fixed platform executable name is constructed here.
 */
export function buildNativeCompiler(
  options: {
    /** Project anchor used by the owning source-plugin cache resolver. */
    cacheBaseDir: string;

    /** Optional explicit cache directory, interpreted by the artifact builder. */
    cacheDir?: string;

    /** Complete environment used to select and key the native host build. */
    env?: NodeJS.ProcessEnv;

    /** Installed ttsc package containing cmd/ttsc and its module metadata. */
    packageRoot: string;

    /**
     * The compiler line of the project at cacheBaseDir when the caller already
     * resolved it (`CompilerTarget.resolve`); resolved here otherwise.
     */
    line?: CompilerTarget.Line;
  },
  build: (
    request: Parameters<typeof buildSourcePlugin>[0],
  ) => string = buildSourcePlugin,
): string {
  const callerEnv = SidecarEnvironment.merge(options.env ?? process.env);
  const line =
    options.line ?? CompilerTarget.resolve(options.cacheBaseDir, callerEnv);
  return build({
    baseDir: options.cacheBaseDir,
    cacheDir: options.cacheDir,
    env: CompilerTarget.buildEnv(callerEnv, line, options.cacheBaseDir),
    label: "compiler host",
    overlayDirs: SourcePluginWorkspace.withCompilerSource(
      SourcePluginWorkspace.findTtscOverlayDirs(),
      callerEnv,
    ),
    pluginName: "ttsc",
    quiet: true,
    source: path.join(options.packageRoot, "cmd", "ttsc"),
    buildLabel: ttscBuildLabel(),
    ttscVersion: readOwnPackageVersion(options.packageRoot),
    tsgoVersion: readGoModuleVersion(options.packageRoot),
  });
}

/**
 * Read the `version` field from `package.json` inside `packageRoot`, falling
 * back to `"0.0.0"` when the file is absent or malformed.
 */
function readOwnPackageVersion(packageRoot: string): string {
  try {
    const pkg = ConfigJsonText.parse(
      fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
    ) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/**
 * Read the full contents of `go.mod` inside `packageRoot` and use it as a
 * version token for the binary cache key. Returns `"unknown"` on read error.
 *
 * Using the entire `go.mod` ensures that any dependency bump (including
 * indirect ones) invalidates the cached binary.
 */
function readGoModuleVersion(packageRoot: string): string {
  try {
    return fs.readFileSync(path.join(packageRoot, "go.mod"), "utf8");
  } catch {
    return "unknown";
  }
}
