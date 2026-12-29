import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { resultFilesystem } from "../cache/resultFilesystem";
import { envelopeDerivation } from "../envelope/envelopeDerivation";
import { findInputRecord } from "./findInputRecord";
import { recordedStateHolds } from "./recordedStateHolds";

/**
 * Compare one derived input with the snapshot that owned it at generation.
 *
 * `findInputRecord` selects the snapshot, and `recordedStateHolds` compares it
 * by its own codec. An unrecorded input supplies no reuse authority.
 *
 * A caller that already read the input hands that reading over. It serves only
 * the comparison whose codec it is: a graph text and a rich predicate still
 * make their own observation.
 *
 * @evidence contracts/common.md#principled-implementation Predicate, graph-text and host-byte snapshots retain their distinct meanings; external spelling authority takes precedence over a physical target's walked-project hash.
 * @evidence contracts/common.md#clear-and-simple-design The owner of the precedence and the owner of the codecs are joined for a generation, and complete and narrow validators share the answer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing snapshot is not replaced by a current hash; byte equality cannot override a recorded graph realpath mismatch.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs name the two owners, the absence of authority and the reading that a caller hands over, before the tags.
 * @evidence contracts/portability.md#os-neutral-implementation Generation identity keys and native filesystem operations distinguish lexical aliases, compiler text semantics and actual case policy across hosts.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The comparison borrows snapshots and retains no result history or native resource.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Fixed manifest probes follow native identity resolution, whose uncached
 *   work includes ancestor/case observations and path text; the project key is
 *   resolved only for an input without a record of its own. Predicate
 *   replay collects its failures and may read bytes or enumerate entries;
 *   legacy graph inputs additionally prove recorded realpath before decoding
 *   and hashing text. Host inputs hash raw bytes with kind fallback after a
 *   failed read. No branch enumerates the whole project here.
 * @evidence contracts/performance.md#reuse-equivalent-work A reading the caller made for the same decision replaces the equal one here. matchesProvenInput and complete admission decide when the comparison itself can be shared or omitted.
 */
export function matchesRecordedInput(
  /**
   * Generation owning the distinct predicate, graph-text and host-byte
   * snapshots.
   */
  cached: TtscCachedProjectTransform,
  /** Native spelling replayed against its owning recorded authority. */
  input: string,
  /**
   * What the caller itself just read of `input`, taken instead of reading it
   * again. Each member an input's own authority does not compare is ignored.
   */
  current: {
    /** Raw host bytes state, as `hostInputStateHash` answers it. */
    hash?: string | null;

    /** Physical target, as `hostInputRealpath` answers it. */
    realpath?: string | null;
  } = {},
): boolean {
  const state = envelopeDerivation(cached);
  const record = findInputRecord(cached, state, input);
  return (
    record !== undefined &&
    recordedStateHolds(
      input,
      record.state,
      resultFilesystem(cached.result),
      state.identityContext,
      current,
    )
  );
}
