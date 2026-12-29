package driver_test

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverDefaultWriteFileReportsParentPathError verifies disk writer errors
// are propagated when output parents cannot be created.
//
// This covers the practical failure branch in DefaultWriteFile without relying
// on platform-specific permission behavior.
//
// 1. Create a regular file where the output directory should be.
// 2. Ask DefaultWriteFile to write a child path under that file.
// 3. Assert the parent creation error is returned to the caller.
//
// @evidence contracts/testing.md#behavioral-verification Calls DefaultWriteFile with a child path beneath an existing regular file and requires a returned error.
// @evidence contracts/testing.md#independent-expectations An authored regular-file parent cannot contain a child; the expected failure follows filesystem topology rather than implementation message text.
// @evidence contracts/testing.md#distinguishing-cases A regular-file obstruction avoids platform-dependent permission assumptions and contrasts TestLoadProgramAppliesItsOptions, whose default writer creates a missing nested directory.
// @evidence contracts/testing.md#execution-ownership The owning Go unit invokes the direct writer on its private t.TempDir; no compiler host or producer runs.
func TestDriverDefaultWriteFileReportsParentPathError(t *testing.T) {
  root := t.TempDir()
  blocked := filepath.Join(root, "blocked")
  if err := os.WriteFile(blocked, []byte("not a directory"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := driver.DefaultWriteFile(filepath.Join(blocked, "out.js"), "exports.value = 1;\n"); err == nil {
    t.Fatal("DefaultWriteFile should report a parent path error")
  }
}
