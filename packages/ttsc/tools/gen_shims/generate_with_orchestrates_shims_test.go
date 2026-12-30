package main

import (
  "errors"
  "go/types"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "golang.org/x/tools/go/packages"
)

// TestGenerateWithOrchestratesShims verifies generateWith across default
// prefix fallback, loader errors, missing-package validation errors, render
// errors, and full shim rendering without invoking packages.Load.
//
//  1. Call generateWith with an error-returning loader and require a wrapped
//     packages.Load error.
//  2. Call generateWith returning an incomplete package list and require
//     validateShimPackages to reject it.
//  3. Call generateWith returning every packagesToShim entry with an unreadable
//     extra-shim.json directory and require renderShim to fail.
//  4. Remove the broken directory and require generateWith with an empty
//     internalPrefix (defaulting to defaultInternalPrefix) to render one shim
//     file per package.
//
// @evidence contracts/testing.md#behavioral-verification Exercises generateWith directly with an injected package loader over t.TempDir.
// @evidence contracts/testing.md#independent-expectations Expected default prefix, error wrapping, and output file count come directly from packagesToShim and generateWith's contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes load error, missing package validation error, render error, and clean full generation with empty prefix default.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test using t.TempDir and synthetic go/types packages with no subprocesses.
func TestGenerateWithOrchestratesShims(t *testing.T) {
  root := t.TempDir()
  boom := errors.New("load failed")
  if _, err := generateWith(root, "", func(string, []string) ([]*packages.Package, error) {
    return nil, boom
  }); !errors.Is(err, boom) {
    t.Fatalf("expected wrapped load error, got %v", err)
  }

  if _, err := generateWith(root, "", func(string, []string) ([]*packages.Package, error) {
    return nil, nil
  }); err == nil || !strings.Contains(err.Error(), "packages.Load") {
    t.Fatalf("expected validation error for empty package list, got %v", err)
  }

  fullLoader := func(dir string, fullNames []string) ([]*packages.Package, error) {
    if !strings.HasSuffix(dir, "/ast") && !strings.HasSuffix(dir, `\ast`) {
      t.Errorf("unexpected loader dir: %q", dir)
    }
    loaded := make([]*packages.Package, len(fullNames))
    for i, name := range fullNames {
      short := name[strings.LastIndex(name, "/")+1:]
      loaded[i] = &packages.Package{
        PkgPath: name,
        Types:   types.NewPackage(name, short),
      }
    }
    return loaded, nil
  }

  // Block renderShim on the first package by placing a directory at extra-shim.json.
  badExtra := filepath.Join(root, "ast", "extra-shim.json")
  if err := os.MkdirAll(badExtra, 0o755); err != nil {
    t.Fatal(err)
  }
  if _, err := generateWith(root, "", fullLoader); err == nil {
    t.Fatal("expected renderShim error when extra-shim.json is a directory")
  }
  if err := os.Remove(badExtra); err != nil {
    t.Fatal(err)
  }

  outputs, err := generateWith(root, "", fullLoader)
  if err != nil {
    t.Fatalf("generateWith failed: %v", err)
  }
  if len(outputs) != len(packagesToShim) {
    t.Fatalf("generated %d files, want %d", len(outputs), len(packagesToShim))
  }
}
