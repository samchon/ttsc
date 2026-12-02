//go:build !linux && !darwin && !windows

package main

// readDiskMetadata reports no metadata, so every input is read by content.
func readDiskMetadata(string) diskMetadata {
  return diskMetadata{status: diskUnknown}
}

// clockOwnerSuffix names no directory, since none is trusted here.
func clockOwnerSuffix() string { return "" }

// ownsClockDirectory trusts no directory without metadata to judge it by.
func ownsClockDirectory(string) bool { return false }
