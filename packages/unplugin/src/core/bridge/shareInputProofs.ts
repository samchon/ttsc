import { watchInputEvidenceMatchesDisk } from "../transform/watch/watchInputEvidenceMatchesDisk";

/**
 * Prove inputs for the records of one synchronous inventory, answering each
 * recorded state of an input once (samchon/ttsc#2446).
 *
 * Records of different projects name the same libraries, and equal states of one
 * file have one answer while nothing else can run. A plugin source is proven
 * through the project that built it, and a workspace fact through the
 * environment of its record, so neither is shared. The owner drops the returned
 * function with its inventory, because a later start must read the disk again.
 *
 * @param prove Proves one input against the disk.
 * @evidence contracts/common.md#principled-implementation The key holds everything the shared codecs compare, and the codecs whose proof depends on the project keep their own call.
 * @evidence contracts/common.md#clear-and-simple-design One map from question to answer wraps the existing proof without repeating its rules.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An input without a recorded state is never answered from another record.
 * @evidence contracts/common.md#meaningful-documentation The prose states what is shared, what is not and how long an answer lives.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Inputs are compared by their recorded spelling; another spelling is only proven again.
 * @evidence contracts/performance.md#efficient-algorithms One encoding of the state and one lookup per input.
 * @evidence contracts/performance.md#reuse-equivalent-work Equal questions of one synchronous inventory share an answer, which no edit can separate.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One verdict per distinct state is kept until the caller releases the function.
 */
export function shareInputProofs(
  prove: typeof watchInputEvidenceMatchesDisk = watchInputEvidenceMatchesDisk,
): typeof watchInputEvidenceMatchesDisk {
  const verdicts = new Map<string, boolean>();
  return (file, evidence, filesystem, projectRoot) => {
    const { state, workspace } = evidence;
    if (
      state === undefined ||
      state.codec === "tree" ||
      workspace !== undefined
    ) {
      return prove(file, evidence, filesystem, projectRoot);
    }
    const key = `${file}\0${JSON.stringify(state)}`;
    let verdict = verdicts.get(key);
    if (verdict === undefined) {
      verdict = prove(file, evidence, filesystem, projectRoot);
      verdicts.set(key, verdict);
    }
    return verdict;
  };
}
