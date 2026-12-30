package pathidentity

import (
  "os"
  "path/filepath"
  "testing"
)

// TestRegularFileCountsAsMissingFolder verifies that querying a regular file
// as a folder returns CaseMissing (matching namesNothing's contract on POSIX
// and Windows alike), so descendants below a regular file inherit the nearest
// existing ancestor directory's case policy instead of degrading to CaseUnknown.
//
//  1. Create a regular file inside a temporary directory.
//  2. When folderCase is active (Windows / macOS), require CaseIn(file) == CaseMissing.
//  3. When the parent directory ignores letter case, require two paths below
//     the regular file differing only in letter case to share the same Key.
//
// @evidence contracts/testing.md#behavioral-verification Queries CaseIn and Key on a real regular file created in t.TempDir.
// @evidence contracts/testing.md#independent-expectations Both POSIX ENOTDIR and Windows non-directory handles mean no folder exists at that path, so descendants inherit the parent directory's case policy.
// @evidence contracts/testing.md#distinguishing-cases Contrasts an existing directory against a regular file inside it and verifies descendant Key folding matches the parent's policy.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test in package pathidentity over t.TempDir.
func TestRegularFileCountsAsMissingFolder(t *testing.T) {
  dir := t.TempDir()
  file := filepath.Join(dir, "leaf.txt")
  if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
    t.Fatal(err)
  }
  if folderCase == nil {
    if got := CaseIn(file); got != CaseTold {
      t.Fatalf("CaseIn(%q) without folderCase = %v, want CaseTold", file, got)
    }
    return
  }
  if got := CaseIn(file); got != CaseMissing {
    t.Fatalf("CaseIn(%q) = %v, want CaseMissing", file, got)
  }
  parentCase := CaseIn(dir)
  if parentCase == CaseIgnored {
    upper := Key(filepath.Join(file, "Sub", "Index.ts"))
    lower := Key(filepath.Join(file, "sub", "index.ts"))
    if upper != lower {
      t.Fatalf("keys below regular file in case-insensitive dir diverged: %q vs %q", upper, lower)
    }
  }
}
