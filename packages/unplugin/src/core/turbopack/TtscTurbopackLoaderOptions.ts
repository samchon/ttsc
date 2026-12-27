import type { TtscUnpluginOptions } from "../options/TtscUnpluginOptions";

/**
 * The options a Turbopack rule hands the loader: the adapter's own options,
 * passed through the rule's `options` object by `withTtsc` or by a rule wired
 * by hand, and the mark of a start that could not invalidate Turbopack's
 * cache.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The type preserves the exact adapter-option domain passed through the
 *   Turbopack rule rather than inventing another compiler override scheme. The
 *   mark works because Turbopack keys a module by its rule's options.
 * @evidence contracts/common.md#clear-and-simple-design
 *   A named boundary extends the common options type by one member.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Options travel through the supported loader rule's options object.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose identifies the producer and rule boundary, with separated tags
 *   following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   The type carries the same native project-config spelling as
 *   TtscUnpluginOptions: relative project paths anchor at process.cwd and absent
 *   project requests discovery. Compiler-owned path settings keep their own
 *   semantics; the loader rule does not convert them to URLs or choose case policy.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   TtscTurbopackLoaderOptions only declares a shape; it has no computation
 *   at runtime.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   TtscTurbopackLoaderOptions only declares a shape; it has no work to reuse
 *   at runtime.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   TtscTurbopackLoaderOptions only declares a shape; it has no handle or
 *   retained state at runtime.
 */
export type TtscTurbopackLoaderOptions = TtscUnpluginOptions & {
  /**
   * Set by `withTtsc`, with a new value at each start, while a stale project
   * record cannot be moved. Turbopack then runs every module again. The loader
   * itself does not read it.
   */
  refusedRecords?: string;
};
