import { resolveSourceBuildCachePaths } from "./resolveSourceBuildCachePaths";

/**
 * The directory ttsc writes into while it proves a project's plugin sources:
 * the source-build cache root (`resolveSourceBuildCachePaths`), where content
 * identities, clock references, load answers and plugin binaries live.
 *
 * Nothing in it is a compiler input. A proof mints a clock reference there,
 * records each identity it reuses and refreshes its answers, so an observer of
 * the project's inputs that heard those writes as changes would prove the
 * sources again, and each proof would write again (samchon/ttsc#1952). Such an
 * observer passes over the directory instead.
 *
 * @param projectRoot The project whose sources are proven, as the proof names
 *   it.
 * @param env The environment that selects the cache (`TTSC_CACHE_DIR`).
 * @returns The absolute cache root the proof's store opens below.
 * @evidence contracts/common.md#principled-implementation The directory is the very root the proof's store resolves, through the same resolver and environment.
 * @evidence contracts/common.md#clear-and-simple-design One query names the storage instead of each observer re-deriving the cache layout.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No directory is created or assumed; an explicit `TTSC_CACHE_DIR` is honored as the store honors it.
 * @evidence contracts/common.md#meaningful-documentation The comment names what lives there, why none of it is an input and what an observer does with it.
 * @evidence contracts/portability.md#os-neutral-implementation Native path resolution, as the cache resolver applies.
 * @evidence contracts/performance.md#efficient-algorithms One workspace-root walk, the cache resolver's own.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The environment can select another cache between observations.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function pluginSourceProofStorage(
  projectRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return resolveSourceBuildCachePaths(projectRoot, undefined, env).root;
}
