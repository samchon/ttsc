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
//
// @evidence contracts/testing.md#behavioral-verification Calls Packages.Import directly for the built-in unsafe package and an unregistered module path.
// @evidence contracts/testing.md#independent-expectations Only unsafe and explicitly checked packages may resolve; any unknown path must return an error rather than consulting the host module cache.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes the special-cased unsafe pseudo-package from an absent user import path.
// @evidence contracts/testing.md#execution-ownership Pure in-memory Go unit test owned by tools/bridgetypes/authoredtypes with no disk or process access.
func TestPackagesImportRejectsUnknownPackage(t *testing.T) {
  pkgs := Packages{}
  if got, err := pkgs.Import("unsafe"); err != nil || got == nil {
    t.Fatalf("Import(unsafe) = (%v, %v), want non-nil package and nil error", got, err)
  }
  if got, err := pkgs.Import("example.com/missing"); err == nil || got != nil || !strings.Contains(err.Error(), "unexpected import") {
    t.Fatalf("Import(missing) = (%v, %v), want unexpected import error", got, err)
  }
}
