package inputledger

import (
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

type emptyRealpathFS struct {
  vfs.FS
}

func (emptyRealpathFS) CaseSensitivity() tspath.CaseSensitivity {
  return tspath.CaseSensitive
}

func (emptyRealpathFS) Realpath(tspath.RootedPath) tspath.RootedPath {
  return ""
}

// TestEmptyRealpathAndEarlyStop verifies that an empty Realpath result from the
// backing filesystem is recorded as a failed realpath observation rather than a
// valid physical path, and that breaking early out of Answers stops iteration
// cleanly after the first ledger entry.
//
//  1. Call Ledger.Realpath over a filesystem returning "" and assert the ledger
//     records Realpath{OK: false, Path: ""} without fabricating a physical path.
//  2. Record two paths in a ledger, iterate with Answers(ledger, nil), break on
//     the first entry, and assert only one entry was visited.
func TestEmptyRealpathAndEarlyStop(t *testing.T) {
  dir := t.TempDir()
  first := filepath.Join(dir, "a.ts")
  second := filepath.Join(dir, "b.ts")

  ledger := New(emptyRealpathFS{})
  rootedFirst := tspath.ToRootedPath(first, tspath.RootedDirectoryPathFromAbsolute(filepath.ToSlash(dir)))
  rootedSecond := tspath.ToRootedPath(second, tspath.RootedDirectoryPathFromAbsolute(filepath.ToSlash(dir)))
  if got := ledger.Realpath(rootedFirst); got != "" {
    t.Fatalf("Realpath(first) = %q, want empty", got)
  }
  if got := ledger.Realpath(rootedSecond); got != "" {
    t.Fatalf("Realpath(second) = %q, want empty", got)
  }

  obs, failure := ledger.Prove(first)
  if failure != "" {
    t.Fatalf("Prove(first) failure = %q, want empty", failure)
  }
  if obs.Realpath == nil || obs.Realpath.OK || obs.Realpath.Path != "" {
    t.Fatalf("expected failed Realpath{OK: false, Path: \"\"}, got %#v", obs.Realpath)
  }

  visited := 0
  for range Answers(ledger, nil) {
    visited++
    break
  }
  if visited != 1 {
    t.Fatalf("Answers early-stop visited %d entries, want 1", visited)
  }
}
