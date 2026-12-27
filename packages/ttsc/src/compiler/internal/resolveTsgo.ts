import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { resolveNativeTypeScriptPackage } from "./resolveNativeTypeScriptPackage";
import { resolvePackageManifestPath } from "./resolvePackageManifestPath";
import { SidecarEnvironment } from "./sharedHost/SidecarEnvironment";

/**
 * Resolve the consumer project's native TypeScript (`tsc`) binary and metadata.
 *
 * Resolution order:
 *
 * 1. Select `opts.binary`, or consult `TTSC_TSGO_BINARY` only when it is absent. A
 *    nonempty override must be an existing absolute path. One that is
 *    physically the compiler the steps below find is that installed compiler
 *    and gets the same answer. Any other returns `{ binary, packageJson: "",
 *    packageRoot, version: "custom" }`.
 * 2. Declared npm aliases targeting TypeScript, then native `typescript`, from
 *    `cwd`.
 * 3. The same discovery from `opts.resolveFrom` (for test harnesses and embedders
 *    that anchor to a different directory).
 *
 * WARNING (samchon/ttsc#2202): ttsx names the compiler it resolved through
 * `TTSC_TSGO_BINARY` for every process of its program. An answer that called it
 * custom took the package's authority away from the program's own builds, and
 * each consumer had to compare the paths again. `packageJson` is empty exactly
 * for a compiler without that authority.
 *
 * Throws a descriptive error when the package or platform path is missing.
 * Manifest read/parse failures can propagate directly. Existence does not
 * certify a regular executable, native ABI or compiler-target compatibility;
 * this operation selects paths and metadata without executing them. Platform
 * package resolution is anchored at the chosen TypeScript manifest and can
 * follow Node's ancestor search, rather than proving both packages occupy one
 * physical installation or declare matching versions.
 *
 * @evidence contracts/common.md#principled-implementation Selected nonempty binary authority precedes project-relative TypeScript lookup, and an override is the installed compiler only when both native physical paths are equal; the chosen manifest anchors Node resolution of the platform package. Returned metadata describes the selected TypeScript manifest, without certifying native executable compatibility or matching platform-package versions.
 * @evidence contracts/common.md#clear-and-simple-design Resolution returns one existing selected path with provenance metadata; package lookup, path comparison and JSON reading are private helpers rather than independent policy copies in launcher consumers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Package names and lib/tsc suffixes follow the native TypeScript distribution contract. Missing dependencies remain descriptive errors rather than invented compiler paths or fixture-specific substitutes.
 * @evidence contracts/common.md#meaningful-documentation Ordered precedence, custom metadata and failures are documented separately, and the fallback anchor member explains its filename semantics following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Native path APIs validate absolute overrides and select the Windows executable suffix; createRequire anchors resolution to actual package files without shell quoting or OS-derived case policy.
 * @evidence contracts/performance.md#efficient-algorithms Up to two anchors delegate ancestor manifest and alias discovery before one platform lookup; an override adds two physical path reads. Dependency declaration counts, alias lookups, manifest bytes and path work determine cost; Windows environment selection scans environment keys through SidecarEnvironment. Returned metadata does not retain parsed manifests.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Overrides and consumer installations are mutable filesystem authority; this resolver owns no dependency invalidation source that could justify retaining a custom result across calls.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Synchronous package reads retain no handles or tasks; returned path and version strings transfer to the caller without a historical metadata table.
 */
export function resolveTsgo(
  opts: {
    /** Explicit path to a native `tsc` binary, selected before any package. */
    binary?: string;

    /** Directory from which to discover native TypeScript. */
    cwd?: string;

    /**
     * Base environment for executable selection. Defaults to the process.
     */
    env?: NodeJS.ProcessEnv;

    /** Caller overrides when the command does not yet need a full environment. */
    envOverrides?: NodeJS.ProcessEnv;

    /**
     * Hear each file that decides the answer just before it is read, absent
     * ones included. While all of them are unchanged, the answer is too.
     */
    onCompilerInput?: (file: string) => void;

    /**
     * Absolute filename used to anchor fallback resolution when the package is
     * absent at cwd. Pass a package.json or module filename, not a directory.
     */
    resolveFrom?: string;
  } = {},
  /** The system the platform package and its executable are named for. */
  host: Pick<NodeJS.Process, "arch" | "platform"> = process,
): {
  /** Absolute path of the selected native `tsc`. */
  binary: string;

  /** Upstream commit the installed package declares, if any. */
  gitHead?: string;

  /** Manifest of the installed package; empty for a custom compiler. */
  packageJson: string;

  /** Directory of the installed package, or of a custom compiler. */
  packageRoot: string;

  /** Manifest of the installed platform package. */
  platformPackageJson?: string;

  /** Version of the installed package; `"custom"` for a custom compiler. */
  version: string;
} {
  const explicit = overridden(opts, host.platform);
  if (explicit === undefined) return resolveInstalled(opts, host);
  opts.onCompilerInput?.(explicit);
  return (
    installedAt(explicit, opts, host) ?? {
      binary: explicit,
      packageJson: "",
      packageRoot: path.dirname(explicit),
      version: "custom",
    }
  );
}

/**
 * The part of compiler resolution a caller needs that only starts the compiler.
 *
 * @evidence contracts/common.md#principled-implementation Both answers select one executable by the same precedence; only the fuller one says which package owns it.
 * @evidence contracts/common.md#clear-and-simple-design The path-only answer sits beside the resolver whose override rule it shares.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An invalid override fails here with the same error; no path is guessed.
 * @evidence contracts/common.md#meaningful-documentation The member states what it leaves out and who may use it.
 * @evidence contracts/portability.md#os-neutral-implementation The shared override check and package lookup keep native paths and environment names.
 * @evidence contracts/performance.md#efficient-algorithms An override costs one environment read and one existence check; only its absence starts the package discovery.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The namespace retains no answer, since overrides and installations are mutable.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained between calls.
 */
export namespace resolveTsgo {
  /**
   * The path of the selected compiler alone. A program under ttsx always has an
   * override, and its hooks ask once for each file they compile alone, so the
   * installed package is not looked up to answer them.
   */
  export function binary(opts: {
    binary?: string;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
  }): string {
    return (
      overridden(opts, process.platform) ??
      resolveInstalled(opts, process).binary
    );
  }
}

/** The compiler the caller or its environment names, if any. */
function overridden(
  opts: {
    binary?: string;
    env?: NodeJS.ProcessEnv;
    envOverrides?: NodeJS.ProcessEnv;
  },
  platform: NodeJS.Platform,
): string | undefined {
  const explicit =
    opts.binary ??
    SidecarEnvironment.read(
      opts.env ?? process.env,
      "TTSC_TSGO_BINARY",
      platform,
      opts.envOverrides,
    );
  if (!explicit) return undefined;
  if (!path.isAbsolute(explicit) || !fs.existsSync(explicit)) {
    throw new Error(
      `ttsc: explicit tsgo binary must be an existing absolute path: ${explicit}`,
    );
  }
  return explicit;
}

/** The installed compiler when `binary` is physically it. */
function installedAt(
  binary: string,
  opts: Parameters<typeof resolveInstalled>[0],
  host: Parameters<typeof resolveInstalled>[1],
): ReturnType<typeof resolveInstalled> | undefined {
  try {
    const installed = resolveInstalled(opts, host);
    return installed.binary === binary ||
      fs.realpathSync.native(installed.binary) ===
        fs.realpathSync.native(binary)
      ? installed
      : undefined;
  } catch {
    // Without an installed compiler the override is the only one there is.
    return undefined;
  }
}

/** Discover the installed compiler, ignoring every override. */
function resolveInstalled(
  opts: {
    cwd?: string;
    onCompilerInput?: (file: string) => void;
    resolveFrom?: string;
  },
  host: Pick<NodeJS.Process, "arch" | "platform">,
) {
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const selected =
    resolveNativeTypeScriptPackage(
      path.join(cwd, "package.json"),
      opts.onCompilerInput,
    ) ??
    (opts.resolveFrom
      ? resolveNativeTypeScriptPackage(opts.resolveFrom, opts.onCompilerInput)
      : undefined);
  if (!selected) {
    throw new Error(
      [
        "ttsc: native TypeScript 7 or newer is required.",
        "Install the native TypeScript compiler in the consuming project:",
        "  npm i -D typescript",
        "For legacy tooling, declare an npm:typescript@^7 alias in package.json.",
      ].join("\n"),
    );
  }

  const { packageJson, manifest } = selected;
  const packageRoot = path.dirname(packageJson);
  const platformPackage = `@typescript/typescript-${host.platform}-${host.arch}`;
  const platformResolver = createRequire(packageJson);
  let platformPackageJson: string;
  try {
    platformPackageJson = resolvePackageManifestPath(
      platformResolver,
      platformPackage,
      opts.onCompilerInput,
    );
  } catch {
    throw new Error(
      [
        `ttsc: platform-specific TypeScript binary not found (${platformPackage}).`,
        "Reinstall the selected native TypeScript package with optional dependencies enabled.",
      ].join("\n"),
    );
  }

  const platformRoot = path.dirname(platformPackageJson);
  const binary = path.join(
    platformRoot,
    "lib",
    host.platform === "win32" ? "tsc.exe" : "tsc",
  );
  opts.onCompilerInput?.(binary);
  if (!fs.existsSync(binary)) {
    throw new Error(`ttsc: TypeScript executable not found: ${binary}`);
  }
  return {
    binary,
    gitHead:
      typeof manifest.gitHead === "string" ? manifest.gitHead : undefined,
    packageJson,
    packageRoot,
    platformPackageJson,
    version:
      typeof manifest.version === "string" ? manifest.version : "unknown",
  };
}
