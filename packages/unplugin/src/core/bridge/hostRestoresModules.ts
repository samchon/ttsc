/**
 * Whether a webpack or Rspack compiler may serve modules in this pass that an
 * earlier pass transformed.
 *
 * A stale module can only come from such a cache, so only then does a record
 * that cannot be moved have to stop the build. A persistent cache reaches back
 * to earlier processes, and the one in memory to earlier passes of this
 * compiler. Webpack names its persistent cache `filesystem`, Rspack 2
 * `persistent`, and Rspack 1 keeps that choice below `experiments`.
 *
 * @param options The compiler's normalized options.
 * @param repeated Whether this compiler had a pass before.
 * @evidence contracts/common.md#principled-implementation The compiler's own cache options decide, as each host documents them.
 * @evidence contracts/common.md#clear-and-simple-design One predicate over the two places a host states its cache.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Options of an unknown form name no cache, and no host is told apart by its version.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the answer matters and what each host calls its cache.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation It reads configuration values and touches no path.
 * @evidenceExclude contracts/performance.md#efficient-algorithms It reads three properties.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work It is asked once per inventory of the records.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function hostRestoresModules(
  options: { cache?: unknown; experiments?: { cache?: unknown } } | undefined,
  repeated: boolean,
): boolean {
  const type = (cache: unknown): unknown =>
    (cache as { type?: unknown } | null | undefined)?.type;
  const caches = [options?.cache, options?.experiments?.cache];
  return (
    caches.some(
      (cache) => type(cache) === "filesystem" || type(cache) === "persistent",
    ) ||
    (repeated && options?.cache !== undefined && options.cache !== false)
  );
}
