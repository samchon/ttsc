import type { IDeclaredPaths } from "./IDeclaredPaths";
import { TsconfigReadTransaction } from "./TsconfigReadTransaction";
import { findDeclaredValue } from "./findDeclaredValue";

/**
 * Locate the nearest `compilerOptions.paths` declaration in the `extends` chain
 * rooted at `tsconfig`. The own config wins over its bases; within an `extends`
 * array, later entries win over earlier ones. A `null` declaration clears what
 * the bases declare, as the compiler merges options, and answers no paths.
 * `seen` breaks circular chains; the compiler reports the actual config error.
 * Optional decoded sources or graph observations share only within the caller's
 * current read; physical cycle guards remain branch-local.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The selector accepts a non-array paths record or the null that clears one,
 *   and the shared value reader supplies nearest-key precedence with its
 *   lexical declaring directory.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   This adapter owns paths shape and result mapping; inheritance, cycles and
 *   best-effort config access stay with findDeclaredValue.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   The shared reader returns the native declaring directory without moving
 *   relative targets to the consumer or guessing a platform package layout.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   It introduces no consumer alias defaults when the declared record is absent.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose states own/later-base precedence and the compiler's ownership
 *   of cycle diagnostics, with tags separated from the description.
 * @evidence contracts/performance.md#efficient-algorithms
 *   The fixed shape selector delegates contextual memoized inheritance. Acyclic
 *   shared nodes select once per query; source/identity witnesses follow
 *   accumulated subtree volume, plus native source/edge/path observations.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   A supplied graph transaction shares source, identity and extends observations;
 *   a legacy map shares decoding. Query selections require matching ancestry
 *   intersections, and observations last only through this freshness transaction.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Acquires no handle, timer or retained state of its own.
 */
export function findDeclaredPaths(
  tsconfig: string,
  seen: Set<string>,
  configs?: Map<string, unknown> | TsconfigReadTransaction,
): IDeclaredPaths | null {
  const declared = findDeclaredValue(
    tsconfig,
    (parsed) => {
      const own = (parsed as { compilerOptions?: { paths?: unknown } })
        .compilerOptions?.paths;
      return typeof own === "object" && !Array.isArray(own)
        ? { paths: own as Record<string, unknown> | null }
        : undefined;
    },
    seen,
    undefined,
    configs,
  );
  return declared === null || declared.value.paths === null
    ? null
    : { baseDir: declared.baseDir, paths: declared.value.paths };
}
