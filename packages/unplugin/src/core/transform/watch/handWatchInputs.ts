import { RECOVERY_TREE_DIGEST } from "./RECOVERY_TREE_DIGEST";
import type { TtscTransformHooks } from "./TtscTransformHooks";
import type { TtscWatchInput } from "./TtscWatchInput";

/**
 * Hand one delivery's watch inputs to the host, each spelling once.
 *
 * The inputs reach here spelled as the host spells the project
 * (`hostSpelling`), which folds the compiler's physical spelling of an input
 * and the adapter's own spelling of the same file, the selected config among
 * them, into one. A host given both would register the file twice, and one
 * comparing its registrations lexically would watch it twice.
 *
 * One spelling can arrive more than once with different evidence, and the
 * registration that carries the most is the one handed over: the project's
 * root-file membership before anything else for the project root, and an
 * evidenced input before a plain one. A graph lists the project root itself as
 * a resolution input, so a failed generation's recovery list named it plainly
 * before its membership, and keeping the first occurrence dropped the
 * membership: nothing then observed a root file appearing, and an input deleted
 * and recreated under a watching Next.js session was never heard again. The
 * order the inputs were derived in decides nothing else; among equals the first
 * stays, so the compiler's evidence, listed first, wins over the adapter's for
 * one file.
 *
 * A host that asked for the membership `"apart"` compares evidence instead of
 * watching. It gets the membership beside the strongest other registration of
 * the root, because neither proves the other.
 *
 * @param hooks The host's hooks; nothing is handed when it takes no inputs.
 * @param inputs The inputs in the order they were derived.
 * @param failed Whether they are a failed generation's, for a batching host.
 * @param environmentInputs Generation-time environment reads for a batching
 *   host's persistent key, including recorded absences.
 * @param wholeEnvironment Digest for a plugin whose reads are undeclared.
 * @evidence contracts/common.md#principled-implementation Exact registration spellings are deduplicated with membership preferred over ordinary evidence and evidence over a recovery-only path; equal-ranked entries retain the first observation. The private source recovery digest accompanies the selected input so it can coexist with membership. A comparing host gets membership under its own key, so no evidence of the root is lost.
 * @evidence contracts/common.md#clear-and-simple-design One precedence pass feeds either the batch callback or individual callbacks, leaving evidence derivation and bundler policy with their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Contract-defined precedence keeps the strongest available input meaning without inventing facts, and batch preference follows the supported callback contract. Undefined recovery means no attachment; null preserves a registered but unavailable source.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains callback preference, deduplication and precedence, with separated tags following documentation guidance.
 * @evidence contracts/performance.md#efficient-algorithms One pass performs N keyed selection operations with fixed rank checks, followed by a U-entry array copy, avoiding pairwise duplicate searches. Duplicate registrations query the weak attachment and copy the selected input only to carry over a missing recovery digest. Map hashing/comparison pays exact spelling text costs, and temporary storage retains U entries/keys. One batch or U individual callback effects add their host-owned work; no-hook delivery returns before selection/allocation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callback delivery is an effect for each module; matching input values do not authorize suppressing another host notification.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The chosen map and batch are call-local; the weak attachment follows its input's lifetime, and host callbacks own retained registrations after delivery.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Deduplicates inputs by their exact spelling and hands them to host callbacks; no path is parsed.
 */
export function handWatchInputs(
  hooks: TtscTransformHooks | undefined,
  inputs: readonly TtscWatchInput[],
  failed?: boolean,
  environmentInputs?: Readonly<Record<string, string | null>>,
  wholeEnvironment?: string,
): void {
  const addWatchFile = hooks?.addWatchFile;
  const addWatchFiles = hooks?.addWatchFiles;
  if (addWatchFile === undefined && addWatchFiles === undefined) return;
  const chosen = new Map<string, TtscWatchInput>();
  for (const input of inputs) {
    const key =
      hooks?.membership === "apart" && rank(input) === 2
        ? `${input.file}\0membership`
        : input.file;
    const kept = chosen.get(key);
    if (kept === undefined) {
      chosen.set(key, input);
      continue;
    }
    const winner = rank(input) > rank(kept) ? input : kept;
    const other = winner === input ? kept : input;
    const recovery = RECOVERY_TREE_DIGEST.get(other);
    const workspace = winner.evidence?.workspace ?? other.evidence?.workspace;
    const combined =
      workspace !== undefined && winner.evidence?.workspace === undefined
        ? { ...winner, evidence: { ...winner.evidence!, workspace } }
        : recovery !== undefined && !RECOVERY_TREE_DIGEST.has(winner)
          ? { ...winner }
          : winner;
    const retainedRecovery = RECOVERY_TREE_DIGEST.get(winner) ?? recovery;
    if (retainedRecovery !== undefined && combined !== winner)
      RECOVERY_TREE_DIGEST.set(combined, retainedRecovery);
    chosen.set(key, combined);
  }
  const distinct = [...chosen.values()];
  if (addWatchFiles !== undefined) {
    if (wholeEnvironment !== undefined)
      addWatchFiles(distinct, failed, environmentInputs, wholeEnvironment);
    else if (environmentInputs === undefined) addWatchFiles(distinct, failed);
    else addWatchFiles(distinct, failed, environmentInputs);
    return;
  }
  for (const input of distinct) addWatchFile!(input.file, input.evidence);
}

/** How much a registration says about its path: membership, evidence, nothing. */
function rank(input: TtscWatchInput): number {
  if (input.evidence?.state?.codec === "membership") return 2;
  return input.evidence === undefined ? 0 : 1;
}
