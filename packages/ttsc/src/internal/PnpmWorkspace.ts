import path from "node:path";

/**
 * The packaged pnpm membership entry used by ttsx and native lint.
 *
 * @evidence contracts/common.md#principled-implementation Both consumers load one packaged entry for workspace manifest parsing and physical member discovery.
 * @evidence contracts/common.md#clear-and-simple-design This binding supplies the type and installed path of the CommonJS entry that can also run in the native host's Node child.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Package-relative lookup does not select whichever consumer dependency is visible from the working directory.
 * @evidence contracts/common.md#meaningful-documentation Native prose names both consumers and their common authority.
 * @evidence contracts/portability.md#os-neutral-implementation Node resolves the package-relative path using native semantics.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The required entry owns discovery. The binding only initializes once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Node caches module initialization. The binding caches no workspace observations.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The module stores a path and required functions, without a native handle or workspace result.
 */
export namespace PnpmWorkspace {
  export const helperPath = path.join(
    __dirname,
    "../../internal/pnpm-workspace.cjs",
  );
  export const {
    discoveryInputs,
    discoverPackages,
    hasInstalledAncestor,
    isInstalledDirectory,
    manifestNames,
    packageDirectoryObservation,
    parsePatterns,
  } = require(helperPath) as Exports;
}

interface DiscoveryInputs {
  entries: Record<string, string>;
  candidates: Record<string, { manifest?: string; physical?: string }>;
}

interface Exports {
  discoveryInputs(
    root: string,
    patterns: readonly string[],
  ): DiscoveryInputs | null;
  discoverPackages(
    root: string,
    patterns: readonly string[],
    candidates?: DiscoveryInputs["candidates"],
  ): readonly {
    directory: string;
    physical: string;
  }[];
  hasInstalledAncestor(directory: string): boolean;
  isInstalledDirectory(
    directory: string,
    observe?: (inputs: readonly string[]) => void,
  ): boolean;
  manifestNames: readonly string[];
  packageDirectoryObservation(parent: string): string;
  parsePatterns(content: string): readonly string[] | null;
}
