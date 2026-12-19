/**
 * A hash another read proved for a path's current bytes, offered to a compiler
 * read replay (samchon/ttsc#2163).
 *
 * The codec says what was hashed. `text` is the compiler's decoded text, the
 * codec of the compiler's own read hashes. `bytes` is the raw file, as the
 * project walk hashes it, which equals the text codec only for a file that
 * starts with no byte-order mark. A replay skips its read only when the hash
 * equals the compiler's and `lends` holds; any read it still makes must agree
 * with this hash too, so a stale proof cannot be recorded beside a passing
 * replay.
 *
 * @evidence contracts/common.md#principled-implementation The codec names the exact bytes or decoded text the proving read hashed, so equality is only taken within one codec.
 * @evidence contracts/common.md#clear-and-simple-design One record carries the hash, its codec and whether it may stand in for a read.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A raw hash whose bytes start with a byte-order mark never lends, because its codec then differs from the compiler's.
 * @evidence contracts/common.md#meaningful-documentation The prose defines both codecs and the two uses a replay makes of the hash.
 * @evidence contracts/portability.md#os-neutral-implementation Hashes are of bytes or decoded text, independent of host path rules.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   A data shape with no behavior.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   A data shape; the replay that consumes it decides reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   It owns no resource.
 */
export interface TtscProvenReadHash {
  readonly codec: "bytes" | "text";
  readonly hash: string;
  readonly lends: boolean;
}
