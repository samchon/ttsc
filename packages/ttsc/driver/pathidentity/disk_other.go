//go:build !windows

package pathidentity

import "path/filepath"

// Physical returns the path of the existing file or folder that path names,
// without links. It repeats the letter case that it was asked with.
//
// @evidence contracts/common.md#principled-implementation The system follows every link of the path to an existing object.
// @evidence contracts/common.md#clear-and-simple-design The standard resolver answers, and this name lets shared code ask on every system.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A path that cannot be followed is an error and never its own spelling.
// @evidence contracts/common.md#meaningful-documentation The comment states the letter case, in which it differs from Windows.
// @evidence contracts/portability.md#os-neutral-implementation The file of each system selects its resolver under one signature.
// @evidence contracts/performance.md#efficient-algorithms One walk over the names of the path.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A link can move, so each call observes the current state.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Physical(path string) (string, error) {
  return filepath.EvalSymlinks(path)
}

// Plain returns path, which has no second spelling here. Windows has prefixes
// for the same file.
//
// @evidence contracts/common.md#principled-implementation A backslash is a character of a name on this system, so nothing is replaced.
// @evidence contracts/common.md#clear-and-simple-design Shared code begins with one call on every system.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No prefix of another system is interpreted.
// @evidence contracts/common.md#meaningful-documentation The comment states why nothing is done.
// @evidence contracts/portability.md#os-neutral-implementation The file of each system owns its spellings.
// @evidenceExclude contracts/performance.md#efficient-algorithms Nothing is computed.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Plain(path string) string {
  return path
}
