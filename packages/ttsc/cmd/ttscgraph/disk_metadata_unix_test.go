//go:build linux || darwin

package main

import (
  "path/filepath"
  "testing"

  "golang.org/x/sys/unix"
)

// TestDiskMetadataTellsAbsenceFromDenial verifies only an error that proves a
// path absent makes it missing.
//
// A missing input is recorded as absent and compared as such later. A denied
// one that was taken for it would drop a source from the project.
//
//  1. Answer the native call with each error, and require its status.
//  2. Read a file, its folder, a device and an absent path.
//
// @evidence contracts/testing.md#behavioral-verification The real reader is called with a native operation that fails, and with the host's own.
// @evidence contracts/testing.md#independent-expectations ENOENT and ENOTDIR are the two errors POSIX gives for a path that does not exist. The other statuses follow from what the test created and from /dev/null.
// @evidence contracts/testing.md#distinguishing-cases Two errors prove absence and two do not. Every kind of object has its own status.
// @evidence contracts/testing.md#execution-ownership The errors are values of the test, so no permission of the host is needed.
func TestDiskMetadataTellsAbsenceFromDenial(t *testing.T) {
  for failure, want := range map[error]diskStatus{
    unix.ENOENT:  diskMissing,
    unix.ENOTDIR: diskMissing,
    unix.EACCES:  diskUnknown,
    unix.ELOOP:   diskUnknown,
  } {
    if metadata := statDiskMetadata("/project", func(string, *unix.Stat_t) error { return failure }); metadata != (diskMetadata{status: want}) {
      t.Errorf("%v gave %+v, want the status %d", failure, metadata, want)
    }
  }
  directory := t.TempDir()
  file := filepath.Join(directory, "file")
  writeGraphFile(t, file, "text")
  for path, want := range map[string]diskStatus{
    file:                             diskFile,
    directory:                        diskDirectory,
    "/dev/null":                      diskOther,
    filepath.Join(directory, "gone"): diskMissing,
    filepath.Join(file, "below"):     diskMissing,
  } {
    if metadata := readDiskMetadata(path); metadata.status != want {
      t.Errorf("%s has the status %d, want %d", path, metadata.status, want)
    }
  }
}
