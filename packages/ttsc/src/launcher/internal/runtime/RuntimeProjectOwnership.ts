import fs from "node:fs";
import path from "node:path";

import { isOutsideRelativePath } from "../../../compiler/internal/isOutsideRelativePath";
import { RuntimeFilesystem } from "./RuntimeFilesystem";
import { realPath } from "./realPath";

/**
 * Physical installed-source and owning-project authority for runtime loading.
 *
 * @evidence contracts/common.md#principled-implementation A shared native installed-directory predicate governs both project traversal and whether a source root belongs to the user. Physical workspace paths retain their own authority.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns the related decisions and nearest-config cache; compiler module-format precedence remains a separate owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Native physical identity proves alternate installed spellings without OS-wide case folding, consumer exceptions or foreign filesystem replacement.
 * @evidence contracts/common.md#meaningful-documentation Public method prose states physical-path preconditions, nearest own-config priority and current cache validation.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The namespace groups operations; each method documents native path and filesystem authority.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups operations; methods choose their algorithms.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Cache validity belongs to nearestTsconfig.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Cache retention belongs to nearestTsconfig.
 */
export namespace RuntimeProjectOwnership {
  interface Lookup {
    candidates: readonly string[];
    result: string | null;
    boundary?: string;
  }
  const cache = new Map<string, Lookup>();

  /** The local package namespace inside one pnpm workspace. */
  interface WorkspaceScope {
    workspace: Workspace;
    packageRoot: string | null;
  }

  interface Workspace {
    root: string;
    includes: (manifest: string) => boolean;
  }

  const packageManifests = ["package.json", "package.json5", "package.yaml"];
  const workspaceScopes = new Map<string, WorkspaceScope | null>();
  const preparedScopes = new Map<string, WorkspaceScope | null>();

  /**
   * Whether a checked build from `tsconfig` crosses into another local package
   * with its own compiler config. `real` is the physical source path. Package
   * and workspace boundaries are stable for the runtime process. Package
   * membership uses workspace-relative patterns.
   *
   * @evidence contracts/common.md#principled-implementation Both sides share a pnpm workspace. Relative patterns select the source's package manifest, and the nearest compiler config is within that package. A rooted pattern leaves the existing entry selection in place because its meaning varies with pnpm versions and hosts.
   * @evidence contracts/common.md#clear-and-simple-design This predicate owns the exception to checked build selection. The ordinary dependency lane still resolves project references and builds its own output.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Physical installed boundaries, package manifests and actual nearest configs drive selection without predicting plugin output.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the physical path and stable process premises.
   * @evidence contracts/portability.md#os-neutral-implementation Native realpath and path traversal preserve case and alias behavior. Relative containment uses the shared native path predicate.
   * @evidence contracts/performance.md#efficient-algorithms The scope walk shares visited suffixes and compiles each workspace manifest's patterns once. It checks only manifests on observed ancestors without enumerating the workspace. Only a cross-package candidate consults the nearest config lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work Cached directories and prepared config scopes share stable runtime package observations. Nearest config selection retains its own validation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The process retains a scope entry per visited directory and selected config, plus the patterns from each reached workspace. Reads leave no open handle.
   */
  export function hasWorkspaceDependencyConfig(
    real: string,
    tsconfig: string,
  ): boolean {
    let prepared = preparedScopes.get(tsconfig);
    if (prepared === undefined) {
      prepared = workspaceScope(realPath(path.dirname(tsconfig)));
      preparedScopes.set(tsconfig, prepared);
    }
    if (prepared === null) return false;
    const source = workspaceScope(path.dirname(real));
    if (
      source === null ||
      source.workspace !== prepared.workspace ||
      source.packageRoot === null ||
      source.packageRoot === prepared.packageRoot
    )
      return false;
    const ownConfig = nearestTsconfig(real);
    return (
      ownConfig !== null &&
      !isOutsideRelativePath(path.relative(source.packageRoot, ownConfig))
    );
  }

  function workspaceScope(directory: string): WorkspaceScope | null {
    const visited: string[] = [];
    let scope: WorkspaceScope | null = null;
    for (let current = directory; ; current = path.dirname(current)) {
      const cached = workspaceScopes.get(current);
      if (cached !== undefined) {
        scope = cached;
        break;
      }
      visited.push(current);
      if (isInstalledDirectory(current)) break;
      const manifest = path.join(current, "pnpm-workspace.yaml");
      if (RuntimeFilesystem.isFile(manifest)) {
        const workspace = readWorkspace(current, manifest);
        if (workspace !== null) scope = { workspace, packageRoot: null };
        break;
      }
      if (path.dirname(current) === current) break;
    }
    for (let index = visited.length - 1; index >= 0; --index) {
      const current = visited[index]!;
      const manifests =
        scope === null
          ? []
          : packageManifests.filter((file) =>
              RuntimeFilesystem.isFile(path.join(current, file)),
            );
      if (scope !== null && manifests.length !== 0) {
        scope = {
          workspace: scope.workspace,
          packageRoot: workspaceIncludes(scope.workspace, current, manifests)
            ? current
            : null,
        };
      }
      workspaceScopes.set(current, scope);
    }
    return scope;
  }

  function readWorkspace(root: string, manifest: string): Workspace | null {
    try {
      const { parse } = require("yaml") as typeof import("yaml");
      const packages: unknown = parse(
        fs.readFileSync(manifest, "utf8"),
      )?.packages;
      if (
        packages !== undefined &&
        (!Array.isArray(packages) ||
          packages.some((pattern) => typeof pattern !== "string"))
      )
        return null;
      const picomatch = require("picomatch") as (
        patterns: string[],
        options: { posix: true },
      ) => (file: string) => boolean;
      const included: string[] = [];
      const excluded: string[] = [];
      for (const pattern of (packages ?? []) as string[]) {
        // pnpm's glob discovery ignores repeated negation, while !(...) is
        // a pattern and !!(...) excludes that pattern.
        if (pattern.startsWith("!!") && pattern[2] !== "(") continue;
        const negated = pattern.startsWith("!") && pattern[1] !== "(";
        const location = negated ? pattern.slice(1) : pattern;
        if (path.isAbsolute(location)) return null;
        const normalized = path.posix.normalize(location).replace(/\/$/, "");
        // pnpm expands globs against each supported manifest name before
        // tinyglobby matches the paths. The same matcher can test just the
        // ancestors already visited by the runtime's ownership lookup.
        // https://github.com/pnpm/pnpm/blob/v10.6.4/fs/find-packages/src/index.ts
        const target = negated ? excluded : included;
        for (const manifest of packageManifests)
          target.push(`${normalized}/${manifest}`);
      }
      const include = picomatch(included, { posix: true });
      const exclude = picomatch(excluded, { posix: true });
      return {
        root,
        includes: (manifest) => include(manifest) && !exclude(manifest),
      };
    } catch {
      return null;
    }
  }

  function workspaceIncludes(
    workspace: Workspace,
    directory: string,
    manifests: readonly string[],
  ): boolean {
    if (directory === workspace.root) return true;
    const segments = path.relative(workspace.root, directory).split(path.sep);
    if (segments.includes("bower_components")) return false;
    const relative = segments.join("/");
    return manifests.some((manifest) =>
      workspace.includes(`${relative}/${manifest}`),
    );
  }

  /**
   * Whether a physical source path passes through an installed directory. A
   * linked workspace physically outside that directory remains user source.
   * Alternate spellings count only when the native lowercase installed spelling
   * resolves to the same physical directory; failed identity reads prove none.
   *
   * @evidence contracts/common.md#principled-implementation Native dirname traversal applies the same installed-directory identity used by config lookup. Source callers have already resolved links, so installed links to outside workspace targets do not transfer package authority.
   * @evidence contracts/common.md#clear-and-simple-design One ancestor walk delegates the installed spelling decision to the shared private predicate.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A lowercase candidate routes a native identity query; it never establishes case equivalence on its own. No runtime source or root gate is bypassed.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs identify the physical-source precondition, workspace behavior and failed identity boundary.
   * @evidence contracts/portability.md#os-neutral-implementation Native path.dirname preserves platform separators and POSIX backslashes as filename data. realpathSync.native proves actual aliasing without an OS-name casing policy.
   * @evidence contracts/performance.md#efficient-algorithms The walk visits path ancestors and only possible alternate installed basenames incur two native identity reads. Depth and native resolution cost are input-dependent.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Mutable native alias topology is observed for each call rather than retained as a platform capability.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The synchronous walk retains no handles or historical identities.
   */
  export function isInstalledPackageSource(real: string): boolean {
    for (let directory = path.dirname(real); ; ) {
      if (isInstalledDirectory(directory)) return true;
      const parent = path.dirname(directory);
      if (parent === directory) return false;
      directory = parent;
    }
  }

  /**
   * The nearest own tsconfig above a physical source, stopping before the
   * consumer across an installed directory. A package's nearer config wins.
   *
   * Cached walks recheck both candidate files and the native boundary topology.
   * Creating/deleting a config or adding/removing an installed alias therefore
   * cannot retain an earlier consumer or isolated selection. The observer
   * brackets config candidates and alternate directory identities for
   * descriptor dependency recording; it does not pin the filesystem during
   * compilation.
   *
   * @evidence contracts/common.md#principled-implementation Upward traversal selects the first existing config before the installed boundary. Cache entries retain ordered candidates and their stopping boundary; current candidate and native topology checks establish whether the old selection still applies.
   * @evidence contracts/common.md#clear-and-simple-design The same private predicate serves fresh lookup, cached topology validation and installed-source classification. One directory-keyed cache shares the walked suffix without a second casing policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Native file kind and physical alias identity determine selection. Cache invalidation corrects changed inputs directly without caller-specific retries, source gating bypasses or foreign mutation.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs state nearer package-config priority, physical source authority, topology invalidation and the observer's limits.
   * @evidence contracts/portability.md#os-neutral-implementation path.dirname/join and native realpath/stat preserve actual directory spelling and physical links. Alternate spelling succeeds only through observed native aliasing on that filesystem.
   * @evidence contracts/performance.md#efficient-algorithms Fresh lookup walks ancestors and stats each candidate until selection or boundary. Warm lookup rechecks its ordered candidates and possible installed-boundary identities; storing candidate suffix arrays can retain quadratic references over a deep newly walked chain, as with the existing cache representation.
   * @evidence contracts/performance.md#reuse-equivalent-work Directory entries share equivalent suffix walks only while current nearest candidate and stopping-boundary topology agree. Descriptor observations bracket cached candidate liveness and native alias comparisons; no cross-process cache authority is inferred.
   * @evidence contracts/performance.md#bound-retention-and-release-resources This module-lifetime cache retains one entry per observed directory with no explicit capacity or eviction beyond invalidated entries. Queries retain no native handle/task; the runtime process owns cache lifetime and descriptor recording resources.
   */
  export function nearestTsconfig(
    file: string,
    observe: (candidates: readonly string[]) => void = () => {},
  ): string | null {
    let directory = path.dirname(file);
    const chain: string[] = [];
    for (;;) {
      if (isInstalledDirectory(directory, observe))
        return remember(chain, null, [], directory);
      const cached = cache.get(directory);
      if (cached !== undefined) {
        observe(cached.candidates);
        const topologyCurrent =
          (cached.boundary === undefined ||
            isInstalledDirectory(cached.boundary, observe)) &&
          cached.candidates.every(
            (candidate) =>
              !isInstalledDirectory(path.dirname(candidate), observe),
          );
        const current = nearestExisting(cached.candidates);
        observe(cached.candidates);
        if (topologyCurrent && current === cached.result)
          return remember(
            chain,
            cached.result,
            cached.candidates,
            cached.boundary,
          );
        cache.delete(directory);
      }
      chain.push(directory);
      const candidate = path.join(directory, "tsconfig.json");
      observe([candidate]);
      if (RuntimeFilesystem.isFile(candidate))
        return remember(chain, candidate);
      const parent = path.dirname(directory);
      if (parent === directory) return remember(chain, null);
      directory = parent;
    }
  }

  function isInstalledDirectory(
    directory: string,
    observe: (inputs: readonly string[]) => void = () => {},
  ): boolean {
    const basename = path.basename(directory);
    if (basename === "node_modules") return true;
    if (basename.toLowerCase() !== "node_modules") return false;
    const lowercase = path.join(path.dirname(directory), "node_modules");
    const inputs = [directory, lowercase];
    observe(inputs);
    try {
      return (
        fs.realpathSync.native(directory) === fs.realpathSync.native(lowercase)
      );
    } catch {
      return false;
    } finally {
      observe(inputs);
    }
  }

  function nearestExisting(candidates: readonly string[]): string | null {
    for (const candidate of candidates)
      if (RuntimeFilesystem.isFile(candidate)) return path.resolve(candidate);
    return null;
  }

  function remember(
    directories: readonly string[],
    result: string | null,
    tail: readonly string[] = [],
    boundary?: string,
  ): string | null {
    let candidates = [...tail];
    for (let index = directories.length - 1; index >= 0; --index) {
      const directory = directories[index]!;
      candidates = [path.join(directory, "tsconfig.json"), ...candidates];
      cache.set(directory, { candidates, result, boundary });
    }
    return result;
  }
}
