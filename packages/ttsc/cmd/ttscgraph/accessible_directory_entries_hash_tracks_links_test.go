package main

import (
  "crypto/sha256"
  "os"
  "path/filepath"
  "testing"
)

// TestAccessibleDirectoryEntriesHashTracksLinks verifies that
// accessibleDirectoryEntriesHash changes when a directory entry switches
// between a plain directory and a directory link of the same name.
//
// The compiler visits a physical directory once per path, so replacing a plain
// directory with a directory link changes the observed listing even when every
// file and directory name stays identical.
//
//  1. Create a directory containing a file and a plain subdirectory and hash it.
//  2. Replace the plain subdirectory with a directory link of the exact same
//     name pointing elsewhere and hash the parent directory again.
//  3. Require the two hashes to differ and the linked hash to include the
//     directory-link list.
//
// @evidence contracts/testing.md#behavioral-verification Exercises accessibleDirectoryEntriesHash directly over real temporary directories and cross-platform directory links.
// @evidence contracts/testing.md#independent-expectations Expected hash mismatch and exact JSON digest are constructed independently from the created file, directory and link names.
// @evidence contracts/testing.md#distinguishing-cases Compares an ordinary directory against a directory link sharing the exact same name so only the link status differs.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir and createAuxiliaryDirectoryLink without compiler sessions or subprocesses.
func TestAccessibleDirectoryEntriesHashTracksLinks(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  folder := filepath.Join(root, "listed")
  target := filepath.Join(root, "target")
  writeGraphFile(t, filepath.Join(folder, "file.ts"), "")
  if err := os.MkdirAll(filepath.Join(folder, "sub"), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.MkdirAll(target, 0o755); err != nil {
    t.Fatal(err)
  }

  plainHash := accessibleDirectoryEntriesHash(folder)

  if err := os.Remove(filepath.Join(folder, "sub")); err != nil {
    t.Fatal(err)
  }
  createAuxiliaryDirectoryLink(t, target, filepath.Join(folder, "sub"))

  linkedHash := accessibleDirectoryEntriesHash(folder)
  if linkedHash == plainHash {
    t.Fatalf("accessibleDirectoryEntriesHash did not change when plain directory became a directory link: %x", linkedHash)
  }
  wantPlain := sha256.Sum256([]byte(`[["file.ts"],["sub"],[]]`))
  if plainHash != wantPlain {
    t.Fatalf("plain hash mismatch: got %x want %x", plainHash, wantPlain)
  }
  wantLinked := sha256.Sum256([]byte(`[["file.ts"],["sub"],["sub"]]`))
  if linkedHash != wantLinked {
    t.Fatalf("linked hash mismatch: got %x want %x", linkedHash, wantLinked)
  }
}
