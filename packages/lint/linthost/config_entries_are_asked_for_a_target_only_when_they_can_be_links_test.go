package linthost

import (
  "errors"
  "os"
  "testing"
)

// TestConfigEntriesAreAskedForATargetOnlyWhenTheyCanBeLinks verifies the kind of
// a config entry and the reads it costs.
//
// The digest of a directory covers every entry in it. Asking each file for a
// link target opens the whole directory, while a junction that goes unasked is
// taken for something Node never recorded.
//
//  1. Classify every mode Go gives an entry, with and without a readable target.
//  2. Require the word Node uses, the target and the number of reads.
//
// @evidence contracts/testing.md#behavioral-verification Runs the classification both digests of a config dependency take.
// @evidence contracts/testing.md#independent-expectations The kinds are those of Node's Dirent. The modes of a junction, a cloud directory and a socket are the ones Go documents for os.Lstat.
// @evidence contracts/testing.md#distinguishing-cases A junction and a cloud directory share the irregular bit and differ in their target. A link without a readable target contrasts with one that has it.
// @evidence contracts/testing.md#execution-ownership The link reader is a supplied function, so the case touches no file. A real junction belongs to TestWindowsJunctionDependencyEntryMatchesNodeFingerprint.
func TestConfigEntriesAreAskedForATargetOnlyWhenTheyCanBeLinks(t *testing.T) {
  for _, row := range []struct {
    name     string
    mode     os.FileMode
    readable bool
    kind     string
    target   string
    reads    int
  }{
    {"file", 0o644, true, "file", "", 0},
    {"directory", os.ModeDir | 0o755, true, "directory", "", 0},
    {"sticky directory", os.ModeDir | os.ModeSticky | 0o777, true, "directory", "", 0},
    {"link", os.ModeSymlink | 0o777, true, "symlink", "there", 1},
    {"unreadable link", os.ModeSymlink | 0o777, false, "symlink", "<unreadable>", 1},
    {"junction", os.ModeIrregular | 0o666, true, "symlink", "there", 1},
    {"cloud directory", os.ModeDir | os.ModeIrregular | 0o777, false, "directory", "", 1},
    {"socket", os.ModeSocket | 0o755, false, "other", "", 1},
  } {
    reads := 0
    kind, target := configEntryKind(row.name, row.mode, func(location string) (string, error) {
      reads++
      if location != row.name {
        t.Errorf("%s: read %q", row.name, location)
      }
      if !row.readable {
        return "", errors.New("no link")
      }
      return "there", nil
    })
    if kind != row.kind || target != row.target || reads != row.reads {
      t.Errorf("%s: got %q %q after %d reads, want %q %q after %d",
        row.name, kind, target, reads, row.kind, row.target, row.reads)
    }
  }
}
