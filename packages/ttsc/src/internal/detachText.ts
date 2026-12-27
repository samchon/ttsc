/**
 * Copy a part of a text, so that keeping the part does not keep the text.
 *
 * V8 represents what a match or a slice takes from a text as a reference into
 * it. A caller that keeps a few names of a file would hold the whole file in
 * memory for as long. Whoever drops the text and keeps a part copies the part.
 * A path that `node:path` resolved is several times its own length for the same
 * reason: it consists of references to each folder's name and to their joints.
 *
 * @param part Taken from decoded UTF-8, so it holds no lone surrogate.
 * @param encode Write the part's characters to bytes of their own.
 * @returns An equal text that refers to nothing else.
 * @evidence contracts/common.md#principled-implementation Encoding and decoding builds a string of its own, whatever representation the engine chose for the part.
 * @evidence contracts/common.md#clear-and-simple-design One expression, shared by every reader that keeps names and drops the text.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No length decides here from which size on an engine refers instead of copying.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the engine does, whom it costs and who has to copy; the parameter states its condition.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
 * @evidence contracts/performance.md#efficient-algorithms Linear in the part, not in the text.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The copy is the purpose.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The result holds its own characters only, and the bytes in between are dropped.
 */
export function detachText(
  part: string,
  encode: (part: string) => Buffer = (text) => Buffer.from(text, "utf8"),
): string {
  return encode(part).toString("utf8");
}
