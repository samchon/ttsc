//go:build !linux && !darwin && !windows

package main

import "time"

// diskTime is a wall clock time, which no stamp is compared with here.
func diskTime(at time.Time) int64 { return at.UnixNano() }

// readDiskMetadata reports no metadata, so every input is read by content.
func readDiskMetadata(string) diskMetadata {
  return diskMetadata{status: diskUnknown}
}

// readLinkMetadata reports no metadata, so no link is taken as unmoved.
func readLinkMetadata(string) diskMetadata {
  return diskMetadata{status: diskUnknown}
}

// clockOwnerSuffix names no directory, since none is trusted here.
func clockOwnerSuffix() string { return "" }

// ownsClockDirectory trusts no directory without metadata to judge it by.
func ownsClockDirectory(string) bool { return false }
