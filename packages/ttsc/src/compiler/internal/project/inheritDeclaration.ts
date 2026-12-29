/**
 * What a config declares once the configs it extends are taken into account.
 *
 * A declaration is a value, a `null` that clears it, or undefined where the
 * config says nothing. The config's own answer always stands. Without one, the
 * nearest base that gives a value decides, and the kind tells what a `null` of
 * a base means:
 *
 * - `option`: it hides the bases before it, as `mergeCompilerOptions` of
 *   TypeScript-Go does.
 * - `list`: it is passed over. `parseConfig` hands on only arrays of `files`,
 *   `include` and `exclude`.
 *
 * A `null` that a base only inherited is undefined here, so it reaches its
 * direct consumer alone and hides nothing further up (samchon/ttsc#3862).
 *
 * @param own What the config itself declares.
 * @param bases What each direct base answers to this same question, the last
 *   one first. Nothing is asked of a base behind the one that decides.
 * @param kind Whether a compiler option or a file list is inherited.
 * @returns A value, `null` where the config itself clears it, or undefined.
 * @evidence contracts/common.md#principled-implementation Own declarations win, bases are asked from the last to the first, and the two meanings of an inherited null follow the two merges of TypeScript-Go.
 * @evidence contracts/common.md#clear-and-simple-design One rule serves a reader that merges whole records and a reader that searches one key. Paths, cycles and files stay with the readers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Null and undefined stay apart in the answer, so no reader has to guess whether a missing value was cleared.
 * @evidence contracts/common.md#meaningful-documentation The prose defines the three answers and names the compiler function behind each kind.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation It compares declarations and reads no path.
 * @evidence contracts/performance.md#efficient-algorithms It stops at the first base that decides, and an iterable can answer each base only when it is asked.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each reader shares its own completed configs.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It retains no state and acquires no handle.
 */
export function inheritDeclaration<T>(
  own: T | null | undefined,
  bases: Iterable<T | null | undefined>,
  kind: "option" | "list",
): T | null | undefined {
  if (own !== undefined) return own;
  for (const base of bases) {
    if (base === undefined || (base === null && kind === "list")) continue;
    return base ?? undefined;
  }
  return undefined;
}
