package main

import (
  "go/ast"
  "go/parser"
  "go/token"
  "go/types"
  "slices"
  "testing"

  "golang.org/x/tools/go/packages"
)

// TestFunctionCoverageFollowsAliases verifies that Go aliases cannot hide
// usable functions or the missing type behind an alias (samchon/ttsc#3378).
//
//  1. Type-check compiler signatures with predeclared and package aliases.
//  2. Expose a node and a table handle without exposing the table's target.
//  3. Require each callable function and the one unnameable result type.
//
// @evidence contracts/testing.md#behavioral-verification Runs the closure analysis on Go signatures parsed and checked in memory.
// @evidence contracts/testing.md#independent-expectations A plugin can spell any, Node and Table. Only Hidden has no spelling through the exposed declarations. The expected findings omit the forwarded function.
// @evidence contracts/testing.md#distinguishing-cases Exercises a callback, alias chains, container keys and elements, an exposed pointer alias and repeated references to a missing target. TestFunctionCoverageRequiresForwarding checks the bridge declarations.
// @evidence contracts/testing.md#execution-ownership This Go unit uses go/types in process. It loads no compiler module and runs no external command.
func TestFunctionCoverageFollowsAliases(t *testing.T) {
  const upstream = `package core
type Node struct{}
type Expression = Node
type TableData struct{}
type Table = *TableData
type TableRef = Table
type Hidden struct{}
type Missing = *Hidden
type Index = map[Missing][]Missing
type Visit = func(*Expression) any
func StringifyJson(any, string, string) (string, error)
func Read(TableRef) *Expression
func Walk([]Visit)
func Lookup() Index
func Forwarded(any)
`
  fset := token.NewFileSet()
  file, err := parser.ParseFile(fset, "core.go", upstream, 0)
  if err != nil {
    t.Fatal(err)
  }
  pkg, err := (&types.Config{}).Check(internalPrefix+"core", fset, []*ast.File{file}, nil)
  if err != nil {
    t.Fatal(err)
  }
  surface := shimSurface{
    reachable: reachable{"core": {"Node": true, "Table": true}},
    functions: reachable{"core": {"Forwarded": true}},
  }
  findings, _ := analyze(surface, map[string]*packages.Package{"core": {Types: pkg}}, nil, nil)
  var got []string
  for _, item := range findings {
    got = append(got, findingKey(item))
  }
  want := []string{"ESCAPE|core|Hidden", "FUNC|core|Read", "FUNC|core|StringifyJson", "FUNC|core|Walk"}
  if !slices.Equal(got, want) {
    t.Fatalf("alias coverage gaps = %v, want %v", got, want)
  }
}
