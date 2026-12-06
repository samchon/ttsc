/**
 * Options for the synthetic multi-file project used by the cache scenarios.
 *
 * `graphFanout` makes the fixture stamp a reference-graph envelope where every
 * module edges to every sibling plus that many planted
 * `node_modules/dep{j}/index.d.ts` declarations — the shape typia >= 13.1.19
 * produces.
 */
export interface ICacheProjectOptions {
  /** Number of `src/mod{i}.ts` modules; defaults to 6. */
  fileCount?: number;
  /**
   * Stamp a graph where every module edges to every sibling and this many
   * planted `node_modules/dep{j}/index.d.ts` declarations.
   */
  graphFanout?: number;
  /**
   * Hold the native transform for this many milliseconds, so a test can tell
   * the time the compile spends in its own process from the host's synchronous
   * plugin loading around it.
   */
  transformDelayMs?: number;
}
