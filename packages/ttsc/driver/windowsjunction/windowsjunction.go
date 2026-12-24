// Package windowsjunction creates Windows directory junctions without starting
// a process.
package windowsjunction

// Create makes link a directory junction that points to target. A relative
// target is resolved against the working directory, and a network target is
// refused, since a junction names a local volume. A final separator of target
// stays part of the link. A path is never interpreted, whatever characters it
// holds. An occupied link fails and stays as it is.
// Call only after selecting the Windows junction boundary; other platforms use
// their native link implementation, and there Create always fails.
//
// @evidence contracts/common.md#principled-implementation The operation sets the mount-point reparse data that defines a junction, on a directory it created itself.
// @evidence contracts/common.md#clear-and-simple-design One operation with one failure result; the platform files own the native call.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No shell parses the paths and no failure is hidden behind another kind of link.
// @evidence contracts/common.md#meaningful-documentation Native prose states the platform precondition, path resolution, the refused target and the occupied link.
// @evidence contracts/portability.md#os-neutral-implementation Required Windows behavior is isolated in this package's Windows file; callers select this boundary explicitly.
// @evidence contracts/performance.md#efficient-algorithms One directory creation, one open and one control call per junction; no process starts (samchon/ttsc#2299).
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each junction is a distinct filesystem effect, so nothing is reusable between calls.
// @evidence contracts/performance.md#bound-retention-and-release-resources The directory handle closes before return, and a failure removes the directory this call created.
func Create(link, target string) error {
  return create(link, target)
}
