import { Buffer } from "node:buffer";

import type { ITtscGraphDump } from "../structures/ITtscGraphDump";
import type { TtscGraphReadonly } from "./TtscGraphReadonly";

/**
 * The order of a generation's rows, which a dump promises its reader.
 *
 * @evidence contracts/common.md#principled-implementation Every order is by the keys that identify a row, compared as the producer compares them, so rows sorted here and rows sorted there agree.
 * @evidence contracts/common.md#clear-and-simple-design The store, the projection and the model order the same rows by these comparisons alone.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Text is compared by its UTF-8 bytes, because the default order of JavaScript differs above the surrogate range.
 * @evidence contracts/common.md#meaningful-documentation Native prose states what the comparisons are for; each function states its key.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Each function owns its comparison; the namespace groups them.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A comparison has no result another one could share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Comparisons retain nothing.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation compares strings and numbers in memory.
 */
export namespace TtscGraphOrder {
  /**
   * Compare two texts by their UTF-8 bytes, as Go compares strings.
   *
   * @evidence contracts/common.md#principled-implementation UTF-8 byte order is the producer's order of keys, ids and files.
   * @evidence contracts/common.md#clear-and-simple-design One comparison returns the sign every sort and search here needs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Surrogates are encoded instead of being compared as code units.
   * @evidence contracts/common.md#meaningful-documentation The headline names the order and its counterpart; the comment inside states when code units suffice.
   * @evidence contracts/performance.md#efficient-algorithms The first differing code unit decides; only one in the surrogate range encodes the two texts.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A comparison has no result another one could share.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Both buffers are local to the call.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation compares strings in memory, without the locale of the host.
   */
  export function text(left: string, right: string): number {
    if (left === right) return 0;
    const min = left.length < right.length ? left.length : right.length;
    for (let i = 0; i < min; i++) {
      const a = left.charCodeAt(i);
      const b = right.charCodeAt(i);
      if (a !== b) {
        // UTF-8 byte order matches UTF-16 code unit order below the surrogate
        // range, and neither code unit can complete a preceding high surrogate.
        if (a < 0xd800 && b < 0xd800) return a < b ? -1 : 1;
        return Buffer.compare(
          Buffer.from(left, "utf8"),
          Buffer.from(right, "utf8"),
        );
      }
    }
    return left.length < right.length ? -1 : 1;
  }

  /**
   * Compare two nodes of a dump by id.
   *
   * @evidence contracts/common.md#principled-implementation The store proves that one id has one node, so no two nodes of a generation tie.
   * @evidence contracts/common.md#clear-and-simple-design The function names the key and leaves its comparison to text.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the identity decides; no other field breaks a tie that cannot occur.
   * @evidence contracts/common.md#meaningful-documentation The headline states the key.
   * @evidence contracts/performance.md#efficient-algorithms One text comparison decides.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A comparison has no result another one could share.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is allocated or retained.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation compares strings in memory.
   */
  export function nodes(
    left: TtscGraphReadonly<ITtscGraphDump.INode>,
    right: TtscGraphReadonly<ITtscGraphDump.INode>,
  ): number {
    return text(left.id, right.id);
  }

  /**
   * Compare two edges of a dump by source, target and kind.
   *
   * @evidence contracts/common.md#principled-implementation Edges of one source, target and kind belong to one shard, so a stable sort keeps their produced order.
   * @evidence contracts/common.md#clear-and-simple-design The function names three keys in order and leaves their comparison to text.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Equal keys compare equal instead of being ordered by a guess.
   * @evidence contracts/common.md#meaningful-documentation The headline states the keys and their order.
   * @evidence contracts/performance.md#efficient-algorithms At most three text comparisons decide.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A comparison has no result another one could share.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is allocated or retained.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation compares strings in memory.
   */
  export function edges(
    left: TtscGraphReadonly<ITtscGraphDump.IEdge>,
    right: TtscGraphReadonly<ITtscGraphDump.IEdge>,
  ): number {
    return (
      text(left.from, right.from) ||
      text(left.to, right.to) ||
      text(left.kind, right.kind)
    );
  }
}
