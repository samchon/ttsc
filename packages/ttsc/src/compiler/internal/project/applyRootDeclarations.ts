import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";

/**
 * Apply one config to a private copy of its inherited root declarations.
 * TypeScript-Go's parseConfig blocks inheritance for any local declaration and
 * forwards only arrays to the next consumer (#3288).
 *
 * @evidence contracts/common.md#principled-implementation An omitted field keeps its owner. Null removes that owner on this branch. Arrays including empty ones carry the declaring directory.
 * @evidence contracts/common.md#clear-and-simple-design Both the graph reader and linear chain fallback apply the same three fields to their own record.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Presence and the raw array value decide ownership independently for each field.
 * @evidence contracts/common.md#meaningful-documentation The caller supplies a writable copy and the directory of the declaring config.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The directory is passed through unchanged.
 * @evidence contracts/performance.md#efficient-algorithms Three field checks and at most three owner records per config.
 * @evidence contracts/performance.md#reuse-equivalent-work The raw arrays remain shared with the parsed config.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the current owners remain in the caller's record.
 */
export function applyRootDeclarations(
  roots: Pick<
    NonNullable<ITtscParsedProjectConfig["rootSelection"]>,
    "include" | "exclude" | "files"
  >,
  declared: Readonly<Record<string, unknown>>,
  directory: string,
): void {
  for (const key of ["include", "exclude", "files"] as const) {
    if (!Object.hasOwn(declared, key)) continue;
    const entries = declared[key];
    if (Array.isArray(entries)) roots[key] = { directory, entries };
    else delete roots[key];
  }
}
