import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { observeWorkspaceInput } from "../../../compiler/internal/build/observeWorkspaceInput";
import { isOutsideRelativePath } from "../../../compiler/internal/isOutsideRelativePath";
import { PnpmWorkspace } from "../../../internal/PnpmWorkspace";
import { realPath } from "../../../internal/pathIdentity/realPath";
import { RuntimeFilesystem } from "./RuntimeFilesystem";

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

  /** The nearest workspace and package boundaries of a physical directory. */
  interface WorkspaceScope {
    workspace: Workspace | null;
    packageRoot: string | null;
  }

  type Observe = (paths: readonly string[], observed?: string) => void;

  interface Workspace {
    root: string;
    onlyRoot: boolean;
    candidates(): readonly string[] | null;
    members(): ReadonlySet<string>;
  }

  interface Scopes {
    directories: Map<string, WorkspaceScope | null>;
    packages?: Map<string, boolean>;
    observe?: Observe;
  }
  const runtimeScopes: Scopes = { directories: new Map() };
  const preparedScopes = new Map<
    string,
    {
      scope: WorkspaceScope | null;

      /** Whether the package of a source directory has a config of its own. */
      answers: Map<string, boolean>;
    }
  >();

  /**
   * Whether a checked build from `tsconfig` crosses into another local package
   * with its own compiler config. `real` is the physical source path. Package
   * and workspace boundaries are stable for the runtime process, so a directory
   * is answered once (samchon/ttsc#2499). Package membership uses
   * workspace-relative patterns.
   *
   * @evidence contracts/common.md#principled-implementation The prepared project's workspace must discover the source package, including through a link. The nearest compiler config is within that package. An installed target or a rooted pattern leaves the existing entry selection in place.
   * @evidence contracts/common.md#clear-and-simple-design This predicate owns the exception to checked build selection. The ordinary dependency lane still resolves project references and builds its own output.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Physical installed boundaries, package manifests and actual nearest configs drive selection without predicting plugin output.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the physical path and stable process premises.
   * @evidence contracts/portability.md#os-neutral-implementation Native realpath and path traversal preserve case and alias behavior. Relative containment uses the shared native path predicate.
   * @evidence contracts/performance.md#efficient-algorithms The scope walk shares visited suffixes. The first cross-package candidate with its own config scans the selected glob roots. It resolves each matching directory spelling once, even when it contains multiple manifest files. Later candidates use the same membership set.
   * @evidence contracts/performance.md#reuse-equivalent-work Cached directories, prepared config scopes, their answers per source directory and discovered membership share stable runtime package observations.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The process retains a scope entry per visited directory and selected config, one answer per source directory under each config, plus each reached workspace's glob patterns and observed package roots. Reads leave no open handle.
   */
  export function hasWorkspaceDependencyConfig(
    real: string,
    tsconfig: string,
  ): boolean {
    let prepared = preparedScopes.get(tsconfig);
    if (prepared === undefined) {
      prepared = {
        scope: workspaceScope(
          realPath(path.dirname(tsconfig)),
          runtimeScopes,
          true,
        ),
        answers: new Map(),
      };
      preparedScopes.set(tsconfig, prepared);
    }
    const { scope, answers } = prepared;
    if (scope?.workspace == null) return false;
    const directory = path.dirname(real);
    let answer = answers.get(directory);
    if (answer === undefined) {
      answer = dependencyHasConfig(real, directory, scope, scope.workspace);
      answers.set(directory, answer);
    }
    return answer;
  }

  /** {@link hasWorkspaceDependencyConfig} for one directory of sources. */
  function dependencyHasConfig(
    real: string,
    directory: string,
    prepared: WorkspaceScope,
    workspace: Workspace,
  ): boolean {
    const root = dependencyRoot(directory, prepared, runtimeScopes);
    if (root === null) return false;
    const config = nearestTsconfig(real);
    return (
      config !== null &&
      !isOutsideRelativePath(path.relative(root, config)) &&
      workspace.members().has(root)
    );
  }

  function dependencyRoot(
    directory: string,
    prepared: WorkspaceScope,
    scopes: Scopes,
  ): string | null {
    const root = workspaceScope(directory, scopes)?.packageRoot;
    return root === prepared.packageRoot ? null : (root ?? null);
  }

  /**
   * Resolve package ownership for one emit. Watch cycles may discover new
   * manifests, links, nested packages or nearer configs. Only sources in this
   * invocation share the selected workspace and directory walks. Supply
   * physical source paths. The observer receives the kinds used for selection.
   *
   * @evidence contracts/common.md#principled-implementation Each source uses the nearest config within its own listed package. The scope walk already excluded installed directories. Crossing the package root could select a different package's config.
   * @evidence contracts/common.md#clear-and-simple-design Both runtime and emit use the same dependency root. The emitter can compare the entry package with the workspace root before enumerating other candidates.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Workspace presence comes from the actual pnpm manifest; no package-name or layout convention is assumed.
   * @evidence contracts/common.md#meaningful-documentation The comment states the source spelling, observer and cache lifetime.
   * @evidence contracts/portability.md#os-neutral-implementation Native realpath and dirname traversal preserve platform spelling.
   * @evidence contracts/performance.md#efficient-algorithms Each reached directory contributes at most one config stat, including the observation. The first candidate with a config resolves workspace membership.
   * @evidence contracts/performance.md#reuse-equivalent-work Package lookup uses manifest presence from bounded discovery. Siblings reuse the nearest config or absence from each visited ancestor in the same package. A new emit discards all answers.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The build retains visited directories and bounded package candidates until the caller releases its scope. Synchronous lookups retain no handles.
   */
  export function workspaceBuild(tsconfig: string, observe?: Observe) {
    const scopes: Scopes = { directories: new Map(), observe };
    const directory = realPath(path.dirname(tsconfig));
    const prepared = workspaceScope(directory, scopes, true);
    if (prepared?.workspace == null) return undefined;
    const workspace = prepared.workspace;
    const owners = new Map<string, string | null>();
    return {
      root: prepared.packageRoot ?? directory,
      workspaceRoot: workspace.root,
      directory,
      candidates: workspace.candidates,
      owner(real: string): string | null {
        let current = path.dirname(real);
        let owner = owners.get(current);
        if (owner !== undefined) return owner;
        const root = dependencyRoot(current, prepared, scopes);
        if (root === null) {
          owners.set(current, null);
          return null;
        }
        // The scope walk has already established this package boundary.
        // Only directories below the first config can inherit its answer.
        const visited: string[] = [];
        while (owner === undefined) {
          visited.push(current);
          const candidate = path.join(current, "tsconfig.json");
          if (isFile(candidate, observe)) {
            owner = workspace.members().has(root) ? candidate : null;
            break;
          }
          if (current === root) {
            owner = null;
            break;
          }
          current = path.dirname(current);
          owner = owners.get(current);
        }
        for (const ancestor of visited) owners.set(ancestor, owner);
        return owner;
      },
    };
  }

  function workspaceScope(
    directory: string,
    scopes: Scopes,
    entry = false,
  ): WorkspaceScope | null {
    const { directories, observe } = scopes;
    const visited: string[] = [];
    let scope: WorkspaceScope | null = { workspace: null, packageRoot: null };
    for (let current = directory; ; current = path.dirname(current)) {
      const cached = directories.get(current);
      if (cached !== undefined) {
        scope = cached;
        break;
      }
      if (PnpmWorkspace.isInstalledDirectory(current, observe)) {
        scope = null;
        break;
      }
      visited.push(current);
      const manifest = path.join(current, "pnpm-workspace.yaml");
      if (isFile(manifest, observe)) {
        scope = {
          workspace: readWorkspace(current, manifest, scopes),
          packageRoot: null,
        };
        break;
      }
      if (path.dirname(current) === current) break;
    }
    // Only a dependency can belong through a link from a different tree.
    // An entry without a workspace has no package boundaries to compare.
    if (entry && scope?.workspace == null) return null;
    for (let index = visited.length - 1; index >= 0; --index) {
      const current = visited[index]!;
      if (
        scope !== null &&
        (scopes.packages?.get(current) ??
          PnpmWorkspace.manifestNames.some((file) =>
            isFile(path.join(current, file), observe),
          ))
      )
        scope = { workspace: scope.workspace, packageRoot: current };
      directories.set(current, scope);
    }
    if (
      entry &&
      scope?.workspace?.onlyRoot &&
      scope.workspace.root === scope.packageRoot
    )
      return null;
    return scope;
  }

  function isFile(file: string, observe?: Observe): boolean {
    if (observe === undefined) return RuntimeFilesystem.isFile(file);
    const kind = observeWorkspaceInput(file, "");
    observe([file], kind);
    return kind === "file";
  }

  function readWorkspace(
    root: string,
    manifest: string,
    scopes: Scopes,
  ): Workspace | null {
    const { observe } = scopes;
    try {
      const contents = fs.readFileSync(manifest, "utf8");
      if (observe !== undefined)
        observe(
          [manifest],
          "sha256:" + createHash("sha256").update(contents).digest("hex"),
        );
      const patterns = PnpmWorkspace.parsePatterns(contents);
      if (patterns === null) return null;
      let members: Set<string> | undefined;
      let proof: ReturnType<typeof PnpmWorkspace.discoveryInputs> | undefined;
      const prepareCandidates = (paths?: string[]) => {
        const first = proof === undefined;
        if (proof === undefined)
          proof = PnpmWorkspace.discoveryInputs(root, patterns);
        if (proof === null) return null;
        if (first && observe)
          for (const [parent, observation] of Object.entries(proof.entries))
            observe([parent], observation);
        const packages = (scopes.packages ??= new Map<string, boolean>());
        for (const [directory, candidate] of Object.entries(proof.candidates)) {
          const physical = candidate.physical ?? directory;
          if (candidate.physical !== undefined) {
            // A linked package can be under rootDir only by its lexical path.
            paths?.push(physical);
            if (directory !== physical) paths?.push(directory);
            if (first) observe?.([directory], "realpath:" + physical);
          }
          // Several links may select one physical package. Preserve each
          // link witness and share the package boundary with source lookup.
          if (
            scopes.directories.get(physical) != null ||
            packages.has(physical)
          )
            continue;
          packages.set(physical, candidate.manifest !== undefined);
          if (observe === undefined) continue;
          if (candidate.manifest)
            observe([path.join(physical, candidate.manifest)], "file");
          else
            for (const name of PnpmWorkspace.manifestNames)
              observe([path.join(directory, name)], "missing");
        }
        return proof;
      };
      return {
        root,
        onlyRoot: patterns.length === 0,
        candidates() {
          const paths = [root];
          return patterns.length === 0 || prepareCandidates(paths) !== null
            ? paths
            : null;
        },
        members() {
          if (members === undefined) {
            members = new Set([root]);
            if (patterns.length === 0) return members;
            if (observe !== undefined && proof === undefined)
              prepareCandidates();
            for (const member of PnpmWorkspace.discoverPackages(
              root,
              patterns,
              proof?.candidates,
            )) {
              if (proof == null)
                observe?.([member.directory], "realpath:" + member.physical);
              members.add(member.physical);
            }
          }
          return members;
        },
      };
    } catch {
      return null;
    }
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
    return PnpmWorkspace.hasInstalledAncestor(path.dirname(real));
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
      if (PnpmWorkspace.isInstalledDirectory(directory, observe))
        return remember(chain, null, [], directory);
      const cached = cache.get(directory);
      if (cached !== undefined) {
        observe(cached.candidates);
        const topologyCurrent =
          (cached.boundary === undefined ||
            PnpmWorkspace.isInstalledDirectory(cached.boundary, observe)) &&
          cached.candidates.every(
            (candidate) =>
              !PnpmWorkspace.isInstalledDirectory(
                path.dirname(candidate),
                observe,
              ),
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
