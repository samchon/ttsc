import { compilerInputTextHash } from "ttsc/internal/compiler-input";

import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { hashText } from "../utils/hashText";
import type { TtscProvenReadHash } from "./TtscProvenReadHash";
import { compilerStatKind } from "./compilerStatKind";

/**
 * Replay one compiler read, or take a proven hash in its place.
 *
 * A proven hash that lends and equals the compiler's `expected` hash holds
 * without a read. Otherwise the file is read once: `hash` is its compiler text
 * hash, `null` for a directory or a failed read, as `graphInputReadHash`
 * answers. The same bytes are checked against the proven hash in its own codec,
 * and `contradicted` reports a proof the current file no longer carries,
 * including one whose file can no longer be read. A directory has no bytes, so
 * it contradicts nothing here.
 *
 * @evidence contracts/common.md#principled-implementation The lend compares within the compiler's codec only when the proof says the codecs agree; the read path hashes one buffer in both codecs as the proof requires.
 * @evidence contracts/common.md#clear-and-simple-design One helper owns the lend decision and the read replay for both graph replay sites.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A proof is never taken across codecs, and a read that disagrees with it is reported rather than ignored.
 * @evidence contracts/common.md#meaningful-documentation The prose defines the skipped read, the returned hash and the contradiction.
 * @evidence contracts/portability.md#os-neutral-implementation Reads go through the supplied filesystem view; hashing is byte-exact.
 * @evidence contracts/performance.md#efficient-algorithms A lend costs no filesystem call; a read costs one stat when the kind is unknown, one read and at most two hashes of its bytes.
 * @evidence contracts/performance.md#reuse-equivalent-work The proven hash replaces the read only when it equals the compiler's hash in the compiler's codec.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   The read buffer is released on return; nothing is retained.
 */
export function graphInputReadProof(
  file: string,
  filesystem: TtscTransformFilesystemOperations,
  expected: string | null,
  proven: TtscProvenReadHash | undefined,
  observedKind?: "directory" | "file" | "missing",
): { contradicted: boolean; hash: string | null } {
  if (proven?.lends === true && proven.hash === expected)
    return { contradicted: false, hash: expected };
  const kind = observedKind ?? compilerStatKind(file, filesystem);
  // A directory has no bytes to witness; the caller compares its kind.
  if (kind === "directory") return { contradicted: false, hash: null };
  let bytes: Buffer;
  try {
    bytes = filesystem.readFile(file);
  } catch {
    return { contradicted: proven !== undefined, hash: null };
  }
  const hash = compilerInputTextHash(bytes);
  const witnessed =
    proven === undefined
      ? undefined
      : proven.codec === "text"
        ? hash
        : hashText(bytes);
  return {
    contradicted: witnessed !== undefined && witnessed !== proven!.hash,
    hash,
  };
}
