package vfs

import (
  innertspath "github.com/microsoft/TypeScript/tsc/internal/tspath"
  innervfs "github.com/microsoft/TypeScript/tsc/internal/vfs"
)

// CaseSensitivityOf reports the case policy the filesystem compares names
// with. Plugin code that calls it compiles when a compiler line names the
// method differently.
//
// @evidence contracts/common.md#principled-implementation Returns FS.CaseSensitivity.
// @evidence contracts/common.md#clear-and-simple-design One method call keeps the compiler's own API inside the bridge.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The policy is the filesystem's own answer, not inferred from the OS name.
// @evidence contracts/common.md#meaningful-documentation Native prose states the two spellings and the shared signature.
// @evidence contracts/portability.md#os-neutral-implementation The filesystem implementation owns how it learns its case policy; this function adds no OS assumption.
// @evidenceExclude contracts/performance.md#efficient-algorithms The filesystem returns its stored policy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The function coordinates no shared work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
func CaseSensitivityOf(fs innervfs.FS) innertspath.CaseSensitivity {
  return fs.CaseSensitivity()
}
