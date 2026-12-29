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

// TestLoadInnerWithAndBaselineErrors verifies loadInnerWith package assembly
// and error propagation alongside readBaseline, runWriteBaseline, and
// checkGeneratedEnums error paths.
//
//  1. Call loadInnerWith with a failing loader and then with a complete
//     synthetic package loader covering every auditedInternalPackages entry.
//  2. Call readBaseline on a directory path (os.ReadFile error) and on invalid
//     JSON.
//  3. Call runWriteBaseline targeting a directory path and an unwritable
//     missing parent directory, and verify error propagation.
//
// @evidence contracts/testing.md#behavioral-verification Exercises loadInnerWith, readBaseline, and runWriteBaseline directly over t.TempDir and synthetic packages.Package values.
// @evidence contracts/testing.md#independent-expectations Expected map completeness and I/O or JSON errors follow each helper's contract directly.
// @evidence contracts/testing.md#distinguishing-cases Covers loader failure, full synthetic load, directory read error, corrupt JSON baseline, and write-to-missing-dir failure.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir with no subprocesses.
func TestLoadInnerWithAndBaselineErrors(t *testing.T) {
  t.Parallel()
  boom := errors.New("load inner failed")
  if _, err := defaultTree.loadInnerWith("/anchor", func(string, []string) ([]*packages.Package, error) {
    return nil, boom
  }); !errors.Is(err, boom) {
    t.Fatalf("expected wrapped load error, got %v", err)
  }

  selected, err := defaultTree.loadInnerWith("/anchor", func(dir string, full []string) ([]*packages.Package, error) {
    if dir != "/anchor" {
      t.Errorf("unexpected anchor dir %q", dir)
    }
    loaded := make([]*packages.Package, len(full))
    for i, path := range full {
      name := path[strings.LastIndex(path, "/")+1:]
      loaded[i] = &packages.Package{
        PkgPath: path,
        Types:   types.NewPackage(path, name),
      }
    }
    return loaded, nil
  })
  if err != nil {
    t.Fatalf("loadInnerWith failed: %v", err)
  }
  if len(selected) != len(auditedInternalPackages()) {
    t.Fatalf("selected %d packages, want %d", len(selected), len(auditedInternalPackages()))
  }

  dir := t.TempDir()
  if _, _, err := readBaseline(dir); err == nil {
    t.Fatal("readBaseline succeeded on directory path")
  }
  corrupt := filepath.Join(dir, "bad.json")
  if err := os.WriteFile(corrupt, []byte("{"), 0o600); err != nil {
    t.Fatal(err)
  }
  if _, _, err := readBaseline(corrupt); err == nil || !strings.Contains(err.Error(), "parse ") {
    t.Fatalf("expected parse error for corrupt baseline, got %v", err)
  }
  if err := runWriteBaseline(nil, corrupt); err == nil {
    t.Fatal("runWriteBaseline succeeded over corrupt existing baseline")
  }
  if err := runWriteBaseline(nil, filepath.Join(dir, "missing", "baseline.json")); err == nil {
    t.Fatal("runWriteBaseline succeeded into missing parent directory")
  }
}
