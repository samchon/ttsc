package main

import (
  "os"
  "path/filepath"
  "slices"
  "testing"
)

// Verifies the facade gate names a changed, a missing and an orphaned facade
// file, and nothing else.
//
// A bridge edit that adds, renames or removes an export changes the documented
// plugin surface. CI runs this rule over the real bridges with `-check`, which
// loads them through the go command; the rule itself needs only files.
//
//  1. Commit one current, one changed and one orphaned facade, and leave one
//     generated file out.
//  2. Require exactly the three files that need the generator, in both
//     directions of the comparison.
//
// @evidence contracts/testing.md#behavioral-verification Calls the function main's -check mode reports from, over authored facade files.
// @evidence contracts/testing.md#independent-expectations The three stale paths follow from the authored contents, not from generated output.
// @evidence contracts/testing.md#distinguishing-cases A current facade and an unrelated file separate a real difference from a gate that reports everything; the orphan fails a gate that only visits its own outputs.
// @evidence contracts/testing.md#execution-ownership In-process tools/gen_facade unit over a temporary directory; the build workflow's `shim:facade:check` owns the load of the real bridges.
func TestStaleFacadesNameEveryDifference(t *testing.T) {
  root := t.TempDir()
  write := func(name, text string) string {
    t.Helper()
    file := filepath.Join(root, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    return file
  }
  current := write("ast/"+outputName, "package ast\n")
  changed := write("vfs/cachedvfs/"+outputName, "package cachedvfs // old\n")
  missing := filepath.Join(root, "vfs", outputName)
  orphan := write("gone/go.mod", "module gone\n")
  write("ast/go.sum", "unrelated\n")

  stale, err := staleFacades(root, []facadeOutput{
    {path: current, source: []byte("package ast\n")},
    {path: changed, source: []byte("package cachedvfs\n")},
    {path: missing, source: []byte("package vfs\n")},
  })
  if err != nil {
    t.Fatal(err)
  }
  if want := []string{changed, missing, orphan}; !slices.Equal(stale, want) {
    t.Fatalf("stale facades = %v, want %v", stale, want)
  }
}
