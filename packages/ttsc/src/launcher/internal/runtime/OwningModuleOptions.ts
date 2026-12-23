/**
 * The compiler option that decides the emit format of a file, as declared by
 * the project that emitted it. An absent `module` is a declaration of its own:
 * the compiler then derives the kind from `target`, and every target TypeScript
 * 7 has derives ES modules.
 *
 * @evidence contracts/common.md#principled-implementation The optional module preserves declaration absence, which is a checked project's ES module and not an unowned file; a default here would lose that.
 * @evidence contracts/common.md#clear-and-simple-design The one emit-format input travels through checked-build metadata without unrelated compiler configuration.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The type carries the actual owning-project option rather than assigning a consumer-specific CommonJS or ESM guess.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains what an absent option means, and the member comment defines the declared value.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The optional module string describes compiler emit-format policy, not native paths, processes or filesystem capabilities; the consuming format classifier separately owns native filename and package-scope observations.
 */
export interface OwningModuleOptions {
  /** The project's `module` option as written; absent when not declared. */
  module?: string;
}
