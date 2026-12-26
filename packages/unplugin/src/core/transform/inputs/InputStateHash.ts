import { hashText } from "../utils/hashText";

/**
 * Keep the public directory fingerprint distinct from file content in adapter
 * state (#3343). The extra tag is private to state comparisons. A typed
 * compiler read always keeps its original text hash.
 *
 * @evidence contracts/common.md#principled-implementation The host protocol reserves one digest for directories. The file tag lies outside both the hexadecimal digest and missing grammars.
 * @evidence contracts/common.md#clear-and-simple-design Disk reads and watch captures encode the same state from their own byte or text digest.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The reserved value comes from the documented marker and never replaces a typed read.
 * @evidence contracts/common.md#meaningful-documentation The prose distinguishes private comparisons from producer fingerprints.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller supplies a digest from its own filesystem view.
 * @evidence contracts/performance.md#efficient-algorithms A fixed-length digest comparison requires no second file read.
 * @evidence contracts/performance.md#reuse-equivalent-work The module computes the directory fingerprint once.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The two constant strings live with the module.
 */
export namespace InputStateHash {
  export const directory = hashText("ttsc:host-input:directory\0");
  export const markerFile = "file:" + directory;

  /**
   * Encode a successful file read for comparison with an untyped state.
   *
   * @evidence contracts/common.md#principled-implementation Only the digest reserved for a directory requires a file tag.
   * @evidence contracts/common.md#clear-and-simple-design Both file codecs supply an existing digest.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every encoded value derives from a successful file read.
   * @evidence contracts/common.md#meaningful-documentation The caller must supply a file digest.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No filesystem access.
   * @evidence contracts/performance.md#efficient-algorithms One comparison of hexadecimal digests.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure selection between existing values.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The selection retains no arguments.
   */
  export function file(hash: string): string {
    return hash === directory ? markerFile : hash;
  }
}
