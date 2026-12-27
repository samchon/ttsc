// Package inputpath checks whether a native project input can be indexed by
// its cleaned absolute spelling.
package inputpath

import (
  "os"
  "path/filepath"
  "strings"
)

// Absolute returns a key only when cleaning preserves the native lookup.
// A parent step can cross a link or require a missing directory. A trailing
// separator or dot can require the last entry to resolve as a directory.
//
// @evidence contracts/common.md#principled-implementation The operating system still receives the original operand. Only a representable lookup gets a cleaned key.
// @evidence contracts/common.md#clear-and-simple-design One check serves resident change detection and exported input proofs.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A missing intermediate component can change the answer even when the cleaned path exists.
// @evidence contracts/common.md#meaningful-documentation The comment identifies which path components affect native lookup.
// @evidence contracts/portability.md#os-neutral-implementation The native volume and path separator rules determine component boundaries.
// @evidence contracts/performance.md#efficient-algorithms Scan for parent components only in names containing adjacent dots. No directory listing or link lookup is needed.
// @evidence contracts/performance.md#reuse-equivalent-work The returned absolute key also serves as the caller's map address.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This operation retains no input.
func Absolute(name string) (string, bool) {
  if name == "" {
    return "", false
  }
  if strings.Contains(name, "..") {
    rest := filepath.ToSlash(name[len(filepath.VolumeName(name)):])
    for component := range strings.SplitSeq(rest, "/") {
      if component == ".." {
        return "", false
      }
    }
  }
  last := len(name) - 1
  if last > 0 && (os.IsPathSeparator(name[last]) || name[last] == '.' && os.IsPathSeparator(name[last-1])) {
    if last > len(filepath.VolumeName(name)) {
      return "", false
    }
  }
  absolute, err := filepath.Abs(name)
  return absolute, err == nil
}
