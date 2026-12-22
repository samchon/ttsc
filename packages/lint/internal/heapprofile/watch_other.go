//go:build !linux

package heapprofile

// Watch returns nil: only the Linux CI experiment requests heap snapshots of a
// running session.
//
// @evidence contracts/common.md#principled-implementation Nil is the answer Linux gives when no snapshot was asked for, so the caller needs no branch of its own.
// @evidence contracts/common.md#clear-and-simple-design The function is empty because nothing asks for a snapshot here.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No signal is emulated; the variable and its signal belong to the Linux experiment alone.
// @evidence contracts/common.md#meaningful-documentation The comment states who requests snapshots and where.
// @evidence contracts/portability.md#os-neutral-implementation The build constraint selects this file wherever the Linux one is left out.
// @evidenceExclude contracts/performance.md#efficient-algorithms Nothing is computed.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is acquired.
func Watch(_ []string) func() { return nil }
