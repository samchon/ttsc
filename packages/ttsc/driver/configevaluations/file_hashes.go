package configevaluations

import (
  "crypto/sha256"
  "fmt"
)

// FileHashes supplies Evaluation.Hashes for a single file the loader read.
// Keep its name in Inputs even when the digest is reserved for directories.
// A nil hash entry would incorrectly declare the file absent (#3343).
//
// @evidence contracts/common.md#principled-implementation Hash the bytes consumed by the loader and omit the entry when the wire value would identify a directory.
// @evidence contracts/common.md#clear-and-simple-design The native banner and strip loaders share the single-file projection for JSON, including parse failures.
// @evidence contracts/common.md#prohibited-implementation-shortcuts DirectoryDigest is the protocol's reserved value. The rule is independent of the file name and content format.
// @evidence contracts/common.md#meaningful-documentation The comment distinguishes a withheld entry from observed absence and states the caller's responsibility for Inputs.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Supplied bytes and name are used directly without a filesystem query.
// @evidence contracts/performance.md#efficient-algorithms One digest scans the supplied bytes once. The returned map has at most one entry.
// @evidence contracts/performance.md#reuse-equivalent-work Both loaders use the bytes already read for parsing. Neither reads the file again to compute proof.
// @evidence contracts/performance.md#bound-retention-and-release-resources Only the name and digest can survive in the caller's map. The function retains no data or handles.
func FileHashes(name string, content []byte) map[string]*string {
  digest := fmt.Sprintf("%x", sha256.Sum256(content))
  if digest == DirectoryDigest {
    return nil
  }
  return map[string]*string{name: &digest}
}
