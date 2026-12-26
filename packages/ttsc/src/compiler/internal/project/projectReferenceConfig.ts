import path from "node:path";

/**
 * Name the config a TypeScript project reference requests, even when missing.
 * TypeScript-Go's ToRootedPath accepts both separators and its
 * ResolveConfigFileNameOfProjectReference recognizes only a JSON suffix as
 * a file. A config reference does not expand compiler option templates.
 *
 * @param directory Native directory of the config declaring this reference.
 * @param reference One entry of the config's own references array.
 * @returns The absolute candidate, or undefined for a missing or empty path.
 * @evidence contracts/common.md#principled-implementation The declared spelling determines the candidate before existence checks, as in the compiler.
 * @evidence contracts/common.md#clear-and-simple-design Ownership, trace collection and workspace prebuild share this conversion and keep their own missing-file policies.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The filesystem kind cannot turn a JSON reference into a directory reference or vice versa.
 * @evidence contracts/common.md#meaningful-documentation The summary names both upstream operations and distinguishes references from option paths.
 * @evidence contracts/portability.md#os-neutral-implementation Only config syntax receives separator normalization. The declaring directory remains a native path.
 * @evidence contracts/performance.md#efficient-algorithms Work is linear in the path lengths and performs no filesystem probes.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This conversion has no shared input read. The owner lookup keeps the resolved candidates.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the candidate string escapes.
 */
export function projectReferenceConfig(
  directory: string,
  reference: unknown,
): string | undefined {
  const value = (reference as { path?: unknown } | null)?.path;
  if (typeof value !== "string" || value.length === 0) return undefined;
  const target = path.resolve(directory, value.replaceAll("\\", "/"));
  return target.endsWith(".json") ? target : path.join(target, "tsconfig.json");
}
