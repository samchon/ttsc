import { createRequire } from "node:module";
import path from "node:path";
import { CompilerTarget } from "ttsc/plugin-source";

import { GraphHost } from "./GraphHost";
import type { IGraphHost } from "./IGraphHost";

/**
 * The native `ttscgraph` producer installed with this `@ttsc/graph` release.
 *
 * `@ttsc/graph` lists one `@ttsc/graph-<platform>-<arch>` package per supported
 * target as an exact-version optional dependency. The producer is therefore
 * resolved from `@ttsc/graph`'s own installation, not from the project being
 * graphed: the JavaScript client and its native producer always come from one
 * release, and the directory a launcher starts in does not affect which binary
 * runs.
 *
 * Each platform package ships the TypeScript 7.1 producer. Source builds and
 * graph sessions check the same minimum compiler version.
 *
 * @evidence contracts/common.md#principled-implementation Node module resolution from a file inside the installed package finds the optional platform dependency wherever the package manager placed it; an explicit absolute override keeps precedence. The project's TypeScript line selects among that release's producers through ttsc's CompilerTarget, the owner of line selection.
 * @evidence contracts/common.md#clear-and-simple-design One owner holds the resolution order and the two remedies every launcher, loader and session reports, so their wording cannot drift.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Resolution uses the installed package contract rather than repository layouts, the target project's packages or guessed paths.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain why the producer belongs to this package and what the anchor means.
 * @evidence contracts/portability.md#os-neutral-implementation The platform and architecture name the package and Windows alone adds the executable suffix; Node module resolution handles symlinked and hoisted layouts on every host.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Resolution returns a path string and opens no handle.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Each member performs at most one module resolution or builds one string.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Resolution runs once per launch and caches nothing, so a reinstall between launches is honored.
 */
export namespace InstalledGraphBinary {
  /**
   * Resolve the producer, or `null` when nothing supplies one.
   *
   * 1. `TTSC_GRAPH_BINARY` when it is an absolute path. It is returned without a
   *    filesystem probe, so the spawn owns its executable error; a relative
   *    value is ignored.
   * 2. `@ttsc/graph-<platform>-<arch>/bin/<producer>[.exe]`, resolved by Node
   *    module resolution from `anchor`, a file inside the installed
   *    `@ttsc/graph` package. The producer is the one of the TypeScript line
   *    installed at `projectRoot`; a line newer than every target selects the
   *    newest after ttsc's warning.
   *
   * @evidence contracts/common.md#principled-implementation An absolute override is honored before module resolution walks up from the anchor to the package manager's placement of the platform dependency; CompilerTarget.resolve reads the project's line as source builds do, so an override is never second-guessed by the project.
   * @evidence contracts/common.md#clear-and-simple-design The function owns precedence and lookup; callers own the failure presentation through the shared remedies.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing package resolves to null instead of a guessed path, and the override is not probed on the caller's behalf.
   * @evidence contracts/common.md#meaningful-documentation The numbered list states the precedence, the anchor's meaning and the unprobed override.
   * @evidence contracts/portability.md#os-neutral-implementation path.isAbsolute applies the host's absolute-path rule, and the package and executable names come from the host's platform and architecture.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a path string and opens no handle.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Performs at most one module resolution after the project's line is read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Resolves on every call so a reinstall is honored.
   */
  export function resolve(
    env: NodeJS.ProcessEnv,
    anchor: string,
    projectRoot: string,
    target: Pick<IGraphHost, "platform" | "arch"> = GraphHost.NATIVE,
  ): string | null {
    const override = env.TTSC_GRAPH_BINARY;
    if (override && path.isAbsolute(override)) return override;
    const producer = producerName(CompilerTarget.resolve(projectRoot, env));
    try {
      return createRequire(anchor).resolve(
        `${packageName(target)}/bin/${target.platform === "win32" ? `${producer}.exe` : producer}`,
      );
    } catch {
      return null;
    }
  }

  /**
   * The versioned binary name before the platform adds its suffix.
   *
   * @evidence contracts/common.md#principled-implementation The versioned name matches the platform build output.
   * @evidence contracts/common.md#clear-and-simple-design One mapping serves resolution and its tests.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Names follow the target line, not a fixture or installed version.
   * @evidence contracts/common.md#meaningful-documentation Native prose states where the platform suffix is applied.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The Windows suffix is added by resolve; this returns the platform-neutral stem.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Builds a string and holds nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One interpolation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A constant-time string needs no sharing.
   */
  export function producerName(line: CompilerTarget.Line): string {
    return `ttscgraph-${line}`;
  }

  /**
   * The platform package this process's target selects.
   *
   * @evidence contracts/common.md#principled-implementation The npm platform and architecture strings are the package name's only variable parts.
   * @evidence contracts/common.md#clear-and-simple-design Resolution and the missing-package diagnostic share this one name.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No platform table or alias substitutes for the actual target names.
   * @evidence contracts/common.md#meaningful-documentation The native headline states what the name selects.
   * @evidence contracts/portability.md#os-neutral-implementation the host's platform and architecture carry npm's os and cpu spellings, which the platform manifests declare.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Builds a string and holds nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Concatenates two process properties.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A constant-time string needs no sharing.
   */
  export function packageName(
    target: Pick<IGraphHost, "platform" | "arch"> = GraphHost.NATIVE,
  ): string {
    return `@ttsc/graph-${target.platform}-${target.arch}`;
  }

  /**
   * The diagnostic a launcher, loader or session reports when resolution fails.
   *
   * @evidence contracts/common.md#principled-implementation The remedy names the actual package that resolution looked for and the override that bypasses it.
   * @evidence contracts/common.md#clear-and-simple-design Every failing entry point reports this one text.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The text describes the real installation contract rather than a repository path.
   * @evidence contracts/common.md#meaningful-documentation The native headline states when the diagnostic applies.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Builds a message; the package name carries the only platform-dependent part.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Builds a string and holds nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Concatenates constant text with the package name.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Called once per failed resolution.
   */
  export function missingMessage(
    target: Pick<IGraphHost, "platform" | "arch"> = GraphHost.NATIVE,
  ): string {
    return (
      "@ttsc/graph: could not resolve the ttscgraph binary. " +
      `Install @ttsc/graph with its optional dependencies so ${packageName(target)} is present, ` +
      "or set TTSC_GRAPH_BINARY to an absolute path."
    );
  }

  /**
   * The remedy appended to a serve-protocol or dump-schema mismatch. The
   * installed platform package always matches its `@ttsc/graph` release, so a
   * mismatch means a stale installation or an override naming another build.
   */
  export const MISMATCH_REMEDY =
    "Reinstall @ttsc/graph so its platform package matches this client, " +
    "or point TTSC_GRAPH_BINARY at a matching ttscgraph.";
}
