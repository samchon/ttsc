package banner_test

import (
  "path/filepath"
  "testing"
)

// TestResolveDirLinkEndsOnACycle verifies that the search for the real directory
// of a linked install ends when links name each other.
//
// The driver follows each link itself, because Go does not follow a Windows
// junction. A cycle has no real directory, and an unbounded walk would hang the
// build in front of a broken install.
//
//  1. Link two directories to each other.
//  2. Resolve one of them, and expect either of the two.
//
// @evidence contracts/testing.md#behavioral-verification The walk returns for a cycle that never reaches a directory, and what it returns is a member of the cycle.
// @evidence contracts/testing.md#independent-expectations Every step of a cycle of two leads to one of the two authored names.
// @evidence contracts/testing.md#distinguishing-cases The layouts of the compiler search own links that end at a directory, absolute and relative.
// @evidence contracts/testing.md#execution-ownership The case creates two links in its own temporary folder, on Windows as junctions, and starts no process.
func TestResolveDirLinkEndsOnACycle(t *testing.T) {
  root := t.TempDir()
  first, second := filepath.Join(root, "first"), filepath.Join(root, "second")
  linkDirectory(t, second, first)
  linkDirectory(t, first, second)
  if got := bannerResolveDirLink(first); got != first && got != second {
    t.Fatalf("the cycle of %q and %q resolved to %q", first, second, got)
  }
}
