package main

import (
  "go/ast"
  "go/parser"
  "go/token"
  "go/types"
  "testing"

  "golang.org/x/tools/go/packages"
)

// Verifies that an exposed interface cannot hide a method's enum result
// or drop a member of its published constant family (#3378).
//
//  1. Expose only the interface and expect the missing result type.
//  2. Expose the type and one untyped constant. Expect its missing sibling.
//  3. Expose both constants and require a clean audit.
//
// @evidence contracts/testing.md#behavioral-verification The production audit inspects a type-checked interface and its result family.
// @evidence contracts/testing.md#independent-expectations The only method returns Kind. Its two constants have no explicit type, as in the compiler's serialization kinds.
// @evidence contracts/testing.md#distinguishing-cases A pointer to an interface has no methods. Checking that pointer would miss the first gap. The partial and complete families distinguish type coverage from constant coverage.
// @evidence contracts/testing.md#execution-ownership The unit parses and type-checks a package in memory without a compiler process.
func TestInterfaceMethodExposesEnumResult(t *testing.T) {
  const upstream = `package printer
type Kind int32
const (
  KindUnknown = iota
  KindObject
)
type Resolver interface { Resolve() Kind }
`
  fset := token.NewFileSet()
  file, err := parser.ParseFile(fset, "printer.go", upstream, 0)
  if err != nil {
    t.Fatal(err)
  }
  pkg, err := (&types.Config{}).Check(internalPrefix+"printer", fset, []*ast.File{file}, nil)
  if err != nil {
    t.Fatal(err)
  }
  inner := map[string]*packages.Package{"printer": {Types: pkg}}
  surface := shimSurface{reachable: reachable{"printer": {"Resolver": true}}}
  constants := reachable{}
  gaps, _ := analyze(surface, inner, constants, constants)
  if len(gaps) != 1 || findingKey(gaps[0]) != "ESCAPE|printer|Kind" {
    t.Fatalf("missed interface result type: %+v", gaps)
  }
  surface.reachable.add("printer", "Kind")
  constants.add("printer", "KindUnknown")
  gaps, _ = analyze(surface, inner, constants, constants)
  if len(gaps) != 1 || findingKey(gaps[0]) != "ENUM|printer|KindObject" {
    t.Fatalf("expected the missing untyped sibling: %+v", gaps)
  }
  constants.add("printer", "KindObject")
  if gaps, _ = analyze(surface, inner, constants, constants); len(gaps) != 0 {
    t.Fatalf("complete result family: %+v", gaps)
  }
}
