package main

import (
  "go/types"
  "strings"
  "testing"

  "golang.org/x/tools/go/packages"
)

// TestIndexInternalPackages proves dependency-only internal type packages stay
// available to the named producer-contract scanner and load failures stay fatal.
//
// @evidence contracts/testing.md#behavioral-verification indexInternalPackages keeps dependency-only internal type packages available and reports a package whose types are missing as a closed failure.
// @evidence contracts/testing.md#independent-expectations The expected index entries and error map follow from the synthetic packages the test builds.
// @evidence contracts/testing.md#distinguishing-cases A loaded dependency, the same dependency with nil Types and the same with one error contrast success and failure.
// @evidence contracts/testing.md#execution-ownership TestIndexInternalPackages is a Go unit test of the shim_audit tool package: it calls the analysis helper in-process on literal or synthetic type-checker values and starts no Go toolchain run.
func TestIndexInternalPackages(t *testing.T) {
  dependencyTypes := types.NewPackage(defaultInternalPrefix+"lsp/lsproto", "lsproto")
  dependency := &packages.Package{
    PkgPath: defaultInternalPrefix + "lsp/lsproto",
    Types:   dependencyTypes,
  }
  root := &packages.Package{
    PkgPath: defaultInternalPrefix + "lsp",
    Types:   types.NewPackage(defaultInternalPrefix+"lsp", "lsp"),
    Imports: map[string]*packages.Package{dependency.PkgPath: dependency},
  }
  indexed, errored := indexInternalPackages([]*packages.Package{root})
  if indexed["lsp"] != root || indexed["lsp/lsproto"] != dependency || len(errored) != 0 {
    t.Fatalf("indexed=%+v errored=%+v, want root and dependency", indexed, errored)
  }

  dependency.Types = nil
  indexed, errored = indexInternalPackages([]*packages.Package{root})
  if indexed["lsp/lsproto"] != nil || errored["lsp/lsproto"] == "" {
    t.Fatalf("failed dependency indexed=%+v errored=%+v, want closed failure", indexed, errored)
  }

  // One error leaves partial types behind.
  dependency.Types, dependency.Errors = dependencyTypes, []packages.Error{{Msg: "undefined: Gone"}}
  indexed, errored = indexInternalPackages([]*packages.Package{root})
  if indexed["lsp/lsproto"] != nil || !strings.Contains(errored["lsp/lsproto"], "undefined: Gone") {
    t.Fatalf("erroneous dependency indexed=%+v errored=%+v, want its error", indexed, errored)
  }
}
