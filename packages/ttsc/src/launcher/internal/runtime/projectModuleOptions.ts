import type { OwningModuleOptions } from "./OwningModuleOptions";

/**
 * Copy the declared string module from resolved compiler options. A missing or
 * non-string value stays absent so format selection applies its own compiler
 * default.
 *
 * @evidence contracts/common.md#principled-implementation The string-only projection preserves the declared value and its absence for the input that determines emit format; an invalid option value does not masquerade as a format declaration.
 * @evidence contracts/common.md#clear-and-simple-design One small projection keeps build metadata independent of the full compiler-options object and leaves format policy with RuntimeModuleFormat.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No consumer-specific default or guessed module mode substitutes for the resolved owning-project option.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains rejected value shapes and why absence is retained rather than repeating the member name.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The projection returns a caller-owned one-field value and retains no configuration history, handle or task.
 * @evidenceExclude contracts/performance.md#efficient-algorithms This fixed string-shape projection chooses no traversal, index or processing strategy; format policy remains with RuntimeModuleFormat.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The projection owns no cross-request computation coordinator or configuration invalidation cache.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The module string is a compiler-format option, not a native path, process identity or capability representation; native file/package classification belongs to the format consumer.
 */
export function projectModuleOptions(
  compilerOptions: Record<string, unknown>,
): OwningModuleOptions {
  return typeof compilerOptions.module === "string"
    ? { module: compilerOptions.module }
    : {};
}
