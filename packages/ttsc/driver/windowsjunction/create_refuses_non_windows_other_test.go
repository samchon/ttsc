//go:build !windows

package windowsjunction

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCreateRefusesNonWindows verifies that Create returns a clear refusal on
// non-Windows platforms without touching the filesystem.
//
//  1. Call Create with paths inside t.TempDir.
//  2. Require an error naming the Windows requirement.
//
// @evidence contracts/testing.md#behavioral-verification Exercises Create on non-Windows hosts directly.
// @evidence contracts/testing.md#independent-expectations Non-Windows builds must refuse junction creation with the documented Windows requirement error.
// @evidence contracts/testing.md#distinguishing-cases Covers the non-Windows refusal branch complementing the Windows junction tests.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test over t.TempDir.
func TestCreateRefusesNonWindows(t *testing.T) {
  dir := t.TempDir()
  err := Create(filepath.Join(dir, "link"), filepath.Join(dir, "target"))
  if err == nil || !strings.Contains(err.Error(), "needs Windows") {
    t.Fatalf("Create on non-Windows returned %v, want Windows refusal", err)
  }
}
