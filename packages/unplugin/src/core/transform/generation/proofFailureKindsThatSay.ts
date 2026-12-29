import { PROOF_FAILURE_KINDS } from "./PROOF_FAILURE_KINDS";

/**
 * Collect the kinds of failed proofs that say one thing about their attempt.
 *
 * @evidence contracts/common.md#principled-implementation Each reader derives its kinds from the table that also closes the names.
 * @evidence contracts/common.md#clear-and-simple-design One selection serves the judgment of a compiler snapshot and the retry budget.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A name outside the table is in no set, so it refuses.
 * @evidence contracts/common.md#meaningful-documentation The summary states what is selected, and the table explains the meanings.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Only fixed names are compared.
 * @evidence contracts/performance.md#efficient-algorithms One pass over a fixed table when a reader loads.
 * @evidence contracts/performance.md#reuse-equivalent-work A reader keeps its set for the life of the process.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The set belongs to its reader and has a fixed size.
 */
export function proofFailureKindsThatSay(
  meaning: "learned" | "moved",
): ReadonlySet<string> {
  const table: Readonly<Record<string, readonly string[]>> =
    PROOF_FAILURE_KINDS;
  return new Set(
    Object.keys(table).filter((kind) => table[kind]!.includes(meaning)),
  );
}
