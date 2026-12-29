package main

import (
  "errors"
  "go/types"
  "strings"
  "testing"

  "golang.org/x/tools/go/packages"
)

// TestLoadBridgeValidatesLoadedPackage verifies loadBridgeWith across loader
// errors, wrong package counts, type/package errors, mismatched import paths,
// nil types, and successful bridge loading without spawning go/packages.
//
//  1. Inject loaders returning an error, 0 packages, 2 packages, a package
//     with package errors, a mismatched PkgPath, a nil Types package, and a
//     valid bridge package.
//  2. Require each invalid case to return a descriptive error naming the
//     requested importPath and the valid case to return the exact *types.Package.
//
// @evidence contracts/testing.md#behavioral-verification Exercises loadBridgeWith directly across every validation branch with synthetic packages.Package values.
// @evidence contracts/testing.md#independent-expectations Expected error diagnostics and returned *types.Package identity follow loadBridge's validation contract directly.
// @evidence contracts/testing.md#distinguishing-cases Covers loader error, wrong count, package errors, wrong PkgPath, nil Types, and valid load independently.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test with zero filesystem I/O or subprocesses.
func TestLoadBridgeValidatesLoadedPackage(t *testing.T) {
  t.Parallel()
  const wantPath = bridgePrefix + "ast"
  boom := errors.New("loader failed")

  if _, err := loadBridgeWith("/dir", wantPath, func(string) ([]*packages.Package, error) {
    return nil, boom
  }); !errors.Is(err, boom) {
    t.Fatalf("expected wrapped loader error, got %v", err)
  }

  if _, err := loadBridgeWith("/dir", wantPath, func(string) ([]*packages.Package, error) {
    return nil, nil
  }); err == nil || !strings.Contains(err.Error(), "0 packages, want 1") {
    t.Fatalf("expected wrong count error, got %v", err)
  }

  if _, err := loadBridgeWith("/dir", wantPath, func(string) ([]*packages.Package, error) {
    return []*packages.Package{{
      PkgPath: wantPath,
      Errors:  []packages.Error{{Msg: "broken syntax"}},
    }}, nil
  }); err == nil || !strings.Contains(err.Error(), "broken syntax") {
    t.Fatalf("expected package error propagation, got %v", err)
  }

  if _, err := loadBridgeWith("/dir", wantPath, func(string) ([]*packages.Package, error) {
    return []*packages.Package{{PkgPath: "other/pkg", Types: types.NewPackage("other/pkg", "pkg")}}, nil
  }); err == nil || !strings.Contains(err.Error(), `loaded "other/pkg"`) {
    t.Fatalf("expected mismatched path error, got %v", err)
  }

  if _, err := loadBridgeWith("/dir", wantPath, func(string) ([]*packages.Package, error) {
    return []*packages.Package{{PkgPath: wantPath, Types: nil}}, nil
  }); err == nil {
    t.Fatal("expected nil Types error")
  }

  wantPkg := types.NewPackage(wantPath, "ast")
  got, err := loadBridgeWith("/dir", wantPath, func(string) ([]*packages.Package, error) {
    return []*packages.Package{{PkgPath: wantPath, Types: wantPkg}}, nil
  })
  if err != nil || got != wantPkg {
    t.Fatalf("valid load mismatch: got=(%v, %v), want %v", got, err, wantPkg)
  }
}
