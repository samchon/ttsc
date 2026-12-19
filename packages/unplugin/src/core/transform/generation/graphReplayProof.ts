import path from "node:path";
import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import type { TtscProvenReadHash } from "../inputs/TtscProvenReadHash";
import { toProjectKey } from "../project/toProjectKey";

/**
 * The hashes a capture proved after its compile, offered to its graph replay so
 * a compiler read either proved needs no third read (samchon/ttsc#2163).
 *
 * The external snapshot proved its inputs in the compiler's text codec. The
 * project walk hashed raw bytes, which lend only when the walk read no
 * byte-order mark. A hash the walk reused without a read stands for a file
 * whose metadata signature, change time included, matches the earlier read that
 * produced the hash, so the compiler read the bytes that read hashed. A file
 * the walk saw change during its read lends nothing.
 *
 * @evidence contracts/common.md#principled-implementation Each offered hash keeps the codec of the read that proved it, and only codec-equal hashes lend.
 * @evidence contracts/common.md#clear-and-simple-design One function composes the walk's and the external snapshot's proofs for the replay.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unstable walk keys, byte-order-marked reads and unattributable paths offer no lend.
 * @evidence contracts/common.md#meaningful-documentation The prose states both sources, their codecs and when a walk hash lends.
 * @evidence contracts/portability.md#os-neutral-implementation Project keys come from the capture's own identity context; external spellings are resolved natively.
 * @evidence contracts/performance.md#efficient-algorithms Each lookup costs one map probe and at most one project-key derivation.
 * @evidence contracts/performance.md#reuse-equivalent-work Hashes another read just proved replace a replay read only under the codec rule above.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   The returned closure lives only for the replay that receives it.
 */
export function graphReplayProof(props: {
  external: { readonly textHashes: ReadonlyMap<string, string> };
  identities: FilesystemPathIdentityContext;
  projectRoot: string;
  walk: {
    readonly byteOrderMarked: ReadonlySet<string>;
    readonly hashes: Readonly<Record<string, string>>;
    readonly unstableFiles: ReadonlySet<string>;
  };
}): (file: string) => TtscProvenReadHash | undefined {
  return (file) => {
    const text = props.external.textHashes.get(path.resolve(file));
    if (text !== undefined) return { codec: "text", hash: text, lends: true };
    try {
      const key = toProjectKey(props.projectRoot, file, props.identities);
      return props.walk.unstableFiles.has(key) ||
        !Object.prototype.hasOwnProperty.call(props.walk.hashes, key)
        ? undefined
        : {
            codec: "bytes",
            hash: props.walk.hashes[key]!,
            lends: !props.walk.byteOrderMarked.has(key),
          };
    } catch {
      return undefined;
    }
  };
}
