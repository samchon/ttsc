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

// Verifies that callers can supply compiler objects through public pointer
// fields and take the address of a returned pointer alias (#3378).
//
//  1. Check a fixture with a linked graph, a private field and a pointer alias.
//  2. Require the graph and table consumers to have producers only with roots.
//  3. Keep the private field, separate named type and hidden owner unavailable.
//
// @evidence contracts/testing.md#behavioral-verification Runs the bridge scanner, exposed member analysis and producer closure over in-memory declarations.
// @evidence contracts/testing.md#independent-expectations A caller can follow root.First.Next and pass the address of a table result held in a variable. A private field cannot supply its target.
// @evidence contracts/testing.md#distinguishing-cases Removes each producer independently. A cycle cannot supply its first object. A distinct named type cannot supply the table. The method test covers callbacks.
// @evidence contracts/testing.md#execution-ownership This Go unit uses the parser and type checker in process without a compiler checkout or tool invocation.
func TestProducerSurfaceFollowsPointerFields(t *testing.T) {
  const upstream = `package ast
type Root struct {
  First *Label
  private *Hidden
}
type Label = Node
type Node struct { Next *List }
type List struct { Back *Node }
type Hidden struct{}
type Data struct{}
type Table = *Data
type Handle = Table
type Other *Data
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
  const bridge = `package ast
import inner "github.com/microsoft/TypeScript/tsc/internal/ast"
func Consume(*inner.Label, *inner.List, *inner.Hidden) {}
func TableAt(*inner.Handle) inner.Table { return nil }
func Unrelated() *inner.Other { return nil }
`
  const start = "func Start() *inner.Root\n"
  const table = "func NewTable() inner.Table\n"
  for _, test := range []struct {
    name, producers string
    exposeNode      bool
    want            []string
  }{
    {"both", start + table, true, []string{"Hidden"}},
    {"field cycle", table, true, []string{"Hidden", "List", "Node"}},
    {"hidden owner", start + table, false, []string{"Hidden", "List"}},
    {"alias cycle", start, true, []string{"Data", "Hidden"}},
  } {
    t.Run(test.name, func(t *testing.T) {
      surface := newProducerSurface()
      file, err := parser.ParseFile(fset, "bridge.go", bridge+test.producers, 0)
      if err != nil {
        t.Fatal(err)
      }
      scanProducerFile(file, "ast", nil, inner, &surface)
      exposed := reachable{"ast": {"Root": true, "Node": test.exposeNode, "List": true}}
      addExposedMethodFlow(exposed, inner, &surface)
      gaps := evaluateProducerSurface(canonicalizeProducerSurface(surface, inner), nil).gaps
      var got []string
      for _, gap := range gaps {
        got = append(got, gap.symbol)
      }
      if !slices.Equal(got, test.want) {
        t.Fatalf("pointer producer gaps = %v, want %v", got, test.want)
      }
    })
  }
}
