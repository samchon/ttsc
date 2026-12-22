// Package heapprofile writes the heap profiles a developer or the Linux CI
// experiment asks the lint program for. It imports no part of the rule engine, so
// the unit tests of every system compile the file that is theirs.
package heapprofile

import (
  "os"
  "runtime"
  "runtime/pprof"
)

// Write collects garbage, so the profile holds only what is still live, and
// writes the heap profile to file. The caller closes the file.
//
// @evidence contracts/common.md#principled-implementation A collection right before the profile leaves the live objects, which is what a heap snapshot is asked for.
// @evidence contracts/common.md#clear-and-simple-design The end of a run and a requested snapshot share this one step.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The runtime's own profile is written unchanged and its error is returned.
// @evidence contracts/common.md#meaningful-documentation The comment states why garbage is collected and who closes the file.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The caller opened the file; no path, signal or process is touched here.
// @evidence contracts/performance.md#efficient-algorithms One collection and one encoding of the recorded allocation sites, only when a profile was asked for.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each profile describes the heap at its own moment.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept, and the file belongs to the caller.
func Write(file *os.File) error {
  runtime.GC()
  return pprof.WriteHeapProfile(file)
}
