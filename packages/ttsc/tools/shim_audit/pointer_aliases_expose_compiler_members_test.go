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

// Verifies that a public pointer alias exposes its target's members while
// each producer still requires a reachable receiver (#3378).
//
//  1. Expose two handles to the same compiler object and a distinct type.
//  2. Check the method signatures for a missing public type.
//  3. Require one set of member dependencies across the two handles.
//  4. Supply the owner through either handle or leave the cycle unrooted.
//
// @evidence contracts/testing.md#behavioral-verification Runs the method and escape scans and evaluates the resulting producer graph on type-checked declarations.
// @evidence contracts/testing.md#independent-expectations Either handle permits a Get call and dereferencing Field. Set needs Input. Only Input lacks a public name. A defined pointer has no inherited methods.
// @evidence contracts/testing.md#distinguishing-cases Tests an alias-only receiver, a second spelling, a double pointer and a rootless method cycle. TestProducerSurfaceFollowsPointerFields covers private fields.
// @evidence contracts/testing.md#execution-ownership This Go unit parses and checks declarations in memory without loading the compiler module or running a command.
func TestPointerAliasesExposeCompilerMembers(t *testing.T) {
  const upstream = `package ast
type Data struct { Field **Value }
type Table = *Data
type Ref = Table
type Other *Data
type Value struct{}
type Symbol struct{}
type Input struct{}
func (*Data) Get() *Symbol
func (*Data) Set(*Input)
func (*Data) Clone() Table
`
  fset := token.NewFileSet()
  file, err := parser.ParseFile(fset, "ast.go", upstream, 0)
  if err != nil {
    t.Fatal(err)
  }
  pkg, err := (&types.Config{}).Check(internalPrefix+"ast", fset, []*ast.File{file}, nil)
  if err != nil {
    t.Fatal(err)
  }
  inner := map[string]*packages.Package{"ast": {Types: pkg}}
  exposed := reachable{"ast": {"Table": true, "Ref": true, "Other": true, "Symbol": true, "Value": true}}
  findings, _ := analyze(shimSurface{reachable: exposed}, inner, nil, nil)
  if len(findings) != 1 || findingKey(findings[0]) != "ESCAPE|ast|Input" {
    t.Errorf("missing pointer alias method result in escape audit: %+v", findings)
  }
  surface := newProducerSurface()
  addExposedMethodFlow(exposed, inner, &surface)
  if len(surface.operations) != 4 {
    t.Fatalf("missing pointer alias method result or repeated member scan: %d operations, want 3 methods and one field", len(surface.operations))
  }
  for _, name := range []string{"Symbol", "Value"} {
    surface.add(flowConsume, flowType{pkg: "ast", name: name}, "ast.Use")
  }
  for _, test := range []struct {
    root string
    want []string
  }{
    {"Ref", []string{"Input"}},
    {"Table", []string{"Input"}},
    {"Other", []string{"Symbol", "Value"}},
  } {
    t.Run(test.root, func(t *testing.T) {
      rooted := surface
      rooted.produced = map[flowType]map[string]bool{}
      rooted.add(flowProduce, flowType{pkg: "ast", name: test.root}, "ast.Start")
      var got []string
      for _, gap := range evaluateProducerSurface(canonicalizeProducerSurface(rooted, inner), nil).gaps {
        got = append(got, gap.symbol)
      }
      if !slices.Equal(got, test.want) {
        t.Fatalf("producer gaps = %v, want %v", got, test.want)
      }
    })
  }
}
