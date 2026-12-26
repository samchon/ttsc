import path from "node:path";

import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { GoToolRuns } from "./GoToolRuns";
import type { ITtscSourceBuildCachePaths } from "./ITtscSourceBuildCachePaths";
import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";
import { SourcePluginAdmission } from "./SourcePluginAdmission";
import { resolveSourceBuildCachePaths } from "./resolveSourceBuildCachePaths";

/**
 * The build cache directories of one request, selected once for its records,
 * descriptor answers and binaries, and prepared once for all native hosts it
 * builds.
 *
 * WARNING (samchon/ttsc#2482, samchon/ttsc#2776): every reader and host of a
 * load uses the same root. When each host selected, marked, resolved and
 * maintained it again, an unchanged load paid about thirty filesystem calls for
 * each plugin; when the record store and the descriptor cache selected it for
 * themselves, sixty more.
 *
 * A Go command, a descriptor evaluation or a wait for another builder can take
 * long enough for the directories to be replaced, so an answer is shared only
 * between steps that none of them separates.
 *
 * @evidence contracts/common.md#principled-implementation One request fixes the project, the override and the environment, so its hosts select one root; the count of Go commands and `forget` end the sharing where time passes.
 * @evidence contracts/common.md#clear-and-simple-design Selection and preparation are two steps because the build admits the selected paths before anything is written.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The answers are the layout owner's own; nothing outlives the request or is assumed after a long operation.
 * @evidence contracts/common.md#meaningful-documentation The warning names the repetition and the last paragraph the limit of the sharing.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The layout and path owners keep native semantics.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The members state their cost.
 * @evidence contracts/performance.md#reuse-equivalent-work Builds of one request that no long operation separates share one selection and one preparation.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One path selection and one digest per source of the current load, released with the request.
 */
export class SourceBuildCachePreparation {
  private paths: ITtscSourceBuildCachePaths | undefined;
  private prepared: SourceBuildCachePreparation.IPrepared | undefined;
  private runs = GoToolRuns.count();
  private admitted = false;
  private directories: readonly string[] = [];

  /** The source readings shared by the hosts of this load (#3248). */
  public readonly sourceDigests: Map<string, string>;

  public constructor(
    private readonly request: {
      cacheDir: string | undefined;
      env: NodeJS.ProcessEnv;
      projectRoot: string;
    },
  ) {
    const cache = this;
    this.sourceDigests = new (class extends Map<string, string> {
      public override set(directory: string, digest: string): this {
        if (!this.has(directory)) cache.admitted = false;
        return super.set(directory, digest);
      }
    })();
  }

  /**
   * Protect every source discovered by the loader before the first host can
   * write, including siblings whose local replacements have no digest yet.
   */
  public set buildDirectories(directories: readonly string[]) {
    this.directories = directories;
    this.admitted = false;
  }

  /** The same exclusions apply when a build reopens its record store. */
  public get buildDirectories(): readonly string[] {
    return this.directories;
  }

  /**
   * Check the destinations against all sources, including sibling modules.
   * Reuse admission only for this load's own map between long operations.
   *
   * @evidence contracts/common.md#principled-implementation New source keys and a new selection both invalidate placement. Pending entries are checked before publication.
   * @evidence contracts/common.md#clear-and-simple-design The owner of the paths knows when a wait or command ended their lifetime.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An external map is checked in full on each call.
   * @evidence contracts/common.md#meaningful-documentation The summary states what invalidates admission.
   * @evidence contracts/portability.md#os-neutral-implementation Native child paths pass through the same lexical and physical containment checks as the root.
   * @evidence contracts/performance.md#efficient-algorithms One scan of the shared roots per unchanged selection and population, plus each attempt's new roots.
   * @evidence contracts/performance.md#reuse-equivalent-work An unchanged host hit needs no new source checks. A wait, command or insertion ends reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The load retains its discovered source list and admission flag beside its digests. The merged set lasts one search.
   */
  public admitSources(
    shared: ReadonlyMap<string, string> | undefined,
    pending: ReadonlyMap<string, string>,
  ): ITtscSourceBuildCachePaths {
    const paths = this.select();
    const own = shared === this.sourceDigests;
    const reuse = own && this.admitted;
    if (reuse && pending.size === 0) return paths;
    const sources = new Set(reuse ? [] : this.directories);
    if (!reuse && shared !== undefined)
      for (const directory of shared.keys()) sources.add(directory);
    for (const directory of pending.keys()) sources.add(directory);
    if (sources.size !== 0)
      SourcePluginAdmission.requireCachesOutsideSources(
        [
          paths.root,
          paths.pluginRoot,
          paths.goBuildRoot,
          path.join(
            paths.root,
            SourceBuildCacheLayout.PACKAGE_ARTIFACTS_DIRNAME,
          ),
        ],
        [...sources],
      );
    if (own) this.admitted = true;
    return paths;
  }

  /**
   * The selected directories. Nothing is created.
   *
   * @evidence contracts/common.md#principled-implementation The path owner selects from the request's own project, override and environment.
   * @evidence contracts/common.md#clear-and-simple-design One shared answer behind the expiry check.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed selection is not kept.
   * @evidence contracts/common.md#meaningful-documentation The comment states that the step writes nothing.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The path owner keeps native semantics.
   * @evidence contracts/performance.md#efficient-algorithms One ancestor walk for each sharing interval.
   * @evidence contracts/performance.md#reuse-equivalent-work Later hosts receive the same paths.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The class owns retention.
   */
  public select(): ITtscSourceBuildCachePaths {
    if (this.runs !== GoToolRuns.count()) this.forget();
    return (this.paths ??= resolveSourceBuildCachePaths(
      this.request.projectRoot,
      this.request.cacheDir,
      this.request.env,
    ));
  }

  /**
   * Mark, resolve and maintain the selected root before a build writes to it.
   *
   * A root the caller named through `cacheDir` or `TTSC_CACHE_DIR` is theirs:
   * it is neither marked nor maintained, and its spelling is kept.
   *
   * @evidence contracts/common.md#principled-implementation Ownership decides once whether the root is marked, resolved to its physical spelling and maintained; Go objects are ttsc's only under their own provenance.
   * @evidence contracts/common.md#clear-and-simple-design One branch on ownership returns everything a build asks about its cache.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused or unsafe root throws for each host that asks; only a finished preparation is shared.
   * @evidence contracts/common.md#meaningful-documentation The comment states what a caller-owned root is spared.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The layout owner keeps native semantics.
   * @evidence contracts/performance.md#efficient-algorithms One marker, one physical resolution and one paced maintenance pass for each sharing interval.
   * @evidence contracts/performance.md#reuse-equivalent-work Later hosts receive the same prepared root.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The class owns retention.
   */
  public prepare(): SourceBuildCachePreparation.IPrepared {
    const paths = this.select();
    if (this.prepared !== undefined) return this.prepared;
    const { cacheDir, env } = this.request;
    const managed =
      !cacheDir && !SidecarEnvironment.read(env, "TTSC_CACHE_DIR");
    if (managed)
      SourceBuildCacheLayout.markDefaultWorkspaceCacheRoot(paths.root);
    const pluginRoot = managed
      ? SourceBuildCacheLayout.canonicalPluginCacheRoot(paths.pluginRoot)
      : paths.pluginRoot;
    SourceBuildCacheLayout.maybePruneSourceBuildCaches(
      { ...paths, pluginRoot },
      cacheDir,
      env,
    );
    return (this.prepared = {
      managed,
      managesGoBuildCache: managed && paths.goBuildRootSource === "ttsc-cache",
      pluginRoot,
    });
  }

  /**
   * End the sharing after an operation the Go count does not show: the wait for
   * another builder of the same binary, or a descriptor's evaluation.
   *
   * @evidence contracts/common.md#principled-implementation The next host selects and prepares anew.
   * @evidence contracts/common.md#clear-and-simple-design Both answers and the count are reset together.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No part of an expired answer survives.
   * @evidence contracts/common.md#meaningful-documentation The comment names the operation that needs it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Assignments have no platform behavior.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Resets fixed fields.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The method ends reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The held paths are released.
   */
  public forget(): void {
    this.paths = this.prepared = undefined;
    this.admitted = false;
    this.runs = GoToolRuns.count();
  }
}

export namespace SourceBuildCachePreparation {
  /**
   * What a build asks about its cache.
   *
   * @evidence contracts/common.md#principled-implementation Ownership and location are what preparation decided.
   * @evidence contracts/common.md#clear-and-simple-design Three facts, each named for the decision it carries.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Caller-owned storage is stated, not inferred from a path.
   * @evidence contracts/common.md#meaningful-documentation Each member states what it permits.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A record type has no platform behavior.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record type runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The class owns reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The class owns retention.
   */
  export interface IPrepared {
    /** Whether ttsc owns the root and may prune binaries in it. */
    readonly managed: boolean;

    /** Whether ttsc also owns the Go object cache. */
    readonly managesGoBuildCache: boolean;

    /** Directory of the compiled binaries, physical when ttsc owns it. */
    readonly pluginRoot: string;
  }
}
