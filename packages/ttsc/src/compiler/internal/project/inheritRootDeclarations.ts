import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import { inheritDeclaration } from "./inheritDeclaration";

/**
 * The root declarations of one config over those of its direct bases.
 * TypeScript-Go's parseConfig blocks inheritance for any local declaration and
 * forwards only arrays to the next consumer (#3288).
 *
 * @param declared The config's decoded content.
 * @param directory The directory of the config, which its own arrays carry.
 * @param bases The answers of the direct bases, in declaration order.
 * @evidence contracts/common.md#principled-implementation An omitted field keeps the owner of the last base that has one. Null removes it on this branch. Arrays including empty ones carry the declaring directory.
 * @evidence contracts/common.md#clear-and-simple-design The shared rule of inheritance decides. Both the graph reader and the linear chain fallback pass the same three fields to it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Presence and the raw array value decide ownership independently for each field.
 * @evidence contracts/common.md#meaningful-documentation The parameters name the declaring directory and the order of the bases.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The directory is passed through unchanged.
 * @evidence contracts/performance.md#efficient-algorithms Three field checks per config and at most three per base.
 * @evidence contracts/performance.md#reuse-equivalent-work The raw arrays remain shared with the parsed config.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the current owners remain in the returned record.
 */
export function inheritRootDeclarations(
  declared: Readonly<Record<string, unknown>>,
  directory: string,
  bases: readonly RootDeclarations[],
): RootDeclarations {
  const roots: RootDeclarations = {};
  const nearest = [...bases].reverse();
  for (const key of ["include", "exclude", "files"] as const) {
    const entries = declared[key];
    const effective = inheritDeclaration(
      !Object.hasOwn(declared, key)
        ? undefined
        : Array.isArray(entries)
          ? { directory, entries }
          : null,
      nearest.map((base) => base[key]),
      "list",
    );
    if (effective) roots[key] = effective;
  }
  return roots;
}

type RootDeclarations = Pick<
  NonNullable<ITtscParsedProjectConfig["rootSelection"]>,
  "include" | "exclude" | "files"
>;
