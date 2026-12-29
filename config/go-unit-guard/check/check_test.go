package main

import (
  "fmt"
  "go/ast"
  "go/parser"
  "go/token"
  "go/types"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

type syntheticImporter map[string]*types.Package

func (s syntheticImporter) Import(path string) (*types.Package, error) {
  if pkg, ok := s[path]; ok {
    return pkg, nil
  }
  return nil, fmt.Errorf("unexpected import %q", path)
}

func makeSyntheticImporter(t *testing.T) types.Importer {
  t.Helper()
  files := token.NewFileSet()
  stubs := map[string]string{
    "sync": `package sync
type Map struct{}
func (*Map) Store(key, value any) {}
func (*Map) Load(key any) (any, bool) { return nil, false }
`,
    "sync/atomic": `package atomic
type Int64 struct{}
func (*Int64) Store(int64) {}
func (*Int64) Load() int64 { return 0 }
`,
    "slices": `package slices
func Clone[S ~[]E, E any](s S) S { return s }
`,
    "syscall": `package syscall
func Rmdir(string) error { return nil }
`,
    "testing": `package testing
type T struct{}
`,
  }
  pkgs := make(syntheticImporter, len(stubs))
  for importPath, src := range stubs {
    file, err := parser.ParseFile(files, importPath+".go", src, 0)
    if err != nil {
      t.Fatalf("parse stub %s: %v", importPath, err)
    }
    pkg, err := (&types.Config{}).Check(importPath, files, []*ast.File{file}, nil)
    if err != nil {
      t.Fatalf("type-check stub %s: %v", importPath, err)
    }
    pkgs[importPath] = pkg
  }
  return pkgs
}

// TestCheckRefusesPackageMutationsAndUnknownSystemCalls verifies that the
// static unit-guard checker refuses every package-variable mutation form and
// every unguarded system call while admitting local mutations and allowlisted
// calls.
//
//  1. Build a synthetic Go package on disk containing direct, aliased, slice,
//     builtin (`append`, `clear`, `copy`, `delete`), atomic, `sync.Map`, and
//     unknown `syscall` calls alongside clean local operations.
//  2. Inspect the package in process through `inspect` with an in-memory
//     synthetic importer (no child `go` process and no `GOROOT` lookup).
//  3. Require exact refusal substrings for every forbidden operation and zero
//     refusals for allowed code.
func TestCheckRefusesPackageMutationsAndUnknownSystemCalls(t *testing.T) {
  dir := t.TempDir()
  write := func(name, content string) {
    t.Helper()
    if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  write("prod.go", `package sample

import (
  "sync"
  "sync/atomic"
)

var GlobalInt = 1
var GlobalSlice = []int{1, 2, 3}
var GlobalMap = map[string]int{"a": 1}
var GlobalAtomic atomic.Int64
var GlobalSyncMap sync.Map
`)
  write("sample_test.go", `package sample

import (
  "slices"
  "syscall"
  "testing"
)

func TestForbidden(t *testing.T) {
  GlobalInt = 2
  GlobalInt++
  _ = &GlobalInt
  alias := GlobalSlice
  alias[0] = 9
  clear(GlobalSlice)
  copy(GlobalSlice, []int{4})
  delete(GlobalMap, "a")
  _ = append(GlobalSlice[:0], 7)
  GlobalAtomic.Store(5)
  GlobalSyncMap.Store("k", "v")
  _ = syscall.Rmdir("")
}

func TestAllowed(t *testing.T) {
  local := []int{1, 2}
  local = append(local, 3)
  cloned := append(slices.Clone(GlobalSlice), 4)
  _ = cloned
  _ = GlobalAtomic.Load()
  _, _ = GlobalSyncMap.Load("k")
  _ = &GlobalInt == nil
}
`)

  files := token.NewFileSet()
  found := listing{
    ImportPath: "example.com/sample",
    Dir:        dir,
    GoFiles:    []string{"prod.go", "sample_test.go"},
  }
  refusals, _, err := inspect(files, found, true, makeSyntheticImporter(t))
  if err != nil {
    t.Fatalf("inspect failed: %v", err)
  }

  for _, want := range []struct {
    line   string
    substr string
  }{
    {"sample_test.go:10:", "A test changes sample.GlobalInt"},
    {"sample_test.go:11:", "A test changes sample.GlobalInt"},
    {"sample_test.go:12:", "A test takes the address of sample.GlobalInt"},
    {"sample_test.go:14:", `A test changes what a package variable holds through "alias"`},
    {"sample_test.go:15:", "A test changes sample.GlobalSlice"},
    {"sample_test.go:16:", "A test changes sample.GlobalSlice"},
    {"sample_test.go:17:", "A test changes sample.GlobalMap"},
    {"sample_test.go:18:", "A test changes sample.GlobalSlice"},
    {"sample_test.go:19:", "A test changes sample.GlobalAtomic"},
    {"sample_test.go:20:", "A test changes sample.GlobalSyncMap"},
    {"sample_test.go:21:", "syscall.Rmdir is unknown to the guard of the unit tests"},
  } {
    matched := slices.ContainsFunc(refusals, func(got string) bool {
      return strings.Contains(got, want.line) && strings.Contains(got, want.substr)
    })
    if !matched {
      t.Errorf("missing refusal for %s (%s); got:\n%s", want.line, want.substr, strings.Join(refusals, "\n"))
    }
  }
  for _, got := range refusals {
    if strings.Contains(got, "sample_test.go:2") && !strings.Contains(got, "sample_test.go:20:") && !strings.Contains(got, "sample_test.go:21:") {
      t.Errorf("unexpected refusal in TestAllowed: %s", got)
    }
    if strings.Contains(got, "sample_test.go:3") {
      t.Errorf("unexpected refusal in TestAllowed: %s", got)
    }
  }
}
