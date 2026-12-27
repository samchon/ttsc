package main

import (
  "go/ast"
  "go/parser"
  "go/token"
  "go/types"
  "testing"

  "golang.org/x/tools/go/packages"
)

// Verifies that a restricted bridge alias cannot hide an escaping
// generic result type from the audit (#3557).
//
//  1. Publish functions returning a list of slices and rows of integers.
//  2. Restrict the list alias through a chain and rename the row parameters.
//  3. Require a gap only for List until an unrestricted alias appears.
//
// @evidence contracts/testing.md#behavioral-verification The audit resolves bridge exports and reports unnameable types in the upstream signatures.
// @evidence contracts/testing.md#independent-expectations A slice fails comparable even through Chain. Renaming the element parameter preserves which slices Rows accepts.
// @evidence contracts/testing.md#distinguishing-cases Strict covers Narrow but leaves List exposed through Chain. An additional alias accepts every element and closes that gap.
// @evidence contracts/testing.md#execution-ownership The Go unit checks source strings in memory and needs no compiler checkout or external process.
func TestFunctionCoverageChecksAliasConstraints(t *testing.T) {
  fset := token.NewFileSet()
  parse := func(source string) *ast.File {
    t.Helper()
    file, err := parser.ParseFile(fset, "core.go", source, 0)
    if err != nil {
      t.Fatal(err)
    }
    return file
  }
  upstream := parse(`package core
type List[T any] []T
type Chain[T any] = List[T]
type Narrow[T comparable] = List[T]
type Rows[T any, S ~[]T] []S
func Keys() Narrow[int]
func Numbers() Chain[[]int]
func Read() Rows[int, []int]
`)
  pkg, err := (&types.Config{}).Check(internalPrefix+"core", fset, []*ast.File{upstream}, nil)
  if err != nil {
    t.Fatal(err)
  }
  const declarations = `package core
import original "github.com/microsoft/TypeScript/tsc/internal/core"
type List[T comparable] = original.Chain[T]
type Strict[T comparable] = original.Narrow[T]
type Rows[E any, A ~[]E] = original.Rows[E, A]
var Keys = original.Keys
var Numbers = original.Numbers
var Read = original.Read
`
  audit := func(extra string) []finding {
    t.Helper()
    file := parse(declarations + extra)
    surface := shimSurface{
      fset: fset, files: map[string][]*ast.File{"core": {file}},
      functions: reachable{}, candidates: map[*ast.Ident]flowType{},
    }
    surface.collectFunctions(file, "core", map[string]string{"original": "core"})
    findings, _ := analyze(surface, map[string]*packages.Package{"core": {Types: pkg}}, nil, nil)
    return findings
  }
  if got := audit(""); len(got) != 1 || findingKey(got[0]) != "ESCAPE|core|List" {
    t.Errorf("audit missed the restricted list alias, want only ESCAPE|core|List, got %v", got)
  }
  if got := audit("type Values[E any] = original.Chain[E]\n"); len(got) != 0 {
    t.Errorf("audit ignored the unrestricted alternative, got %v", got)
  }
}
