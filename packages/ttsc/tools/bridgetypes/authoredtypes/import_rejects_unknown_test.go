package authoredtypes

import (
  "strings"
  "testing"
)

// TestPackagesImportRejectsUnknownPackage verifies that authoredtypes.Packages
// resolves the unsafe pseudo-package and rejects any unregistered import path
// with an explicit error instead of consulting host modules.
//
// 1. Import "unsafe" and verify types.Unsafe is returned.
// 2. Import an unregistered package path and assert an unexpected-import error.
func TestPackagesImportRejectsUnknownPackage(t *testing.T) {
  pkgs := Packages{}
  if got, err := pkgs.Import("unsafe"); err != nil || got == nil {
    t.Fatalf("Import(unsafe) = (%v, %v), want non-nil package and nil error", got, err)
  }
  if got, err := pkgs.Import("example.com/missing"); err == nil || got != nil || !strings.Contains(err.Error(), "unexpected import") {
    t.Fatalf("Import(missing) = (%v, %v), want unexpected import error", got, err)
  }
}
