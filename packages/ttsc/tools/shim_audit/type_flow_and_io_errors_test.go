package main

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/tools/bridgetypes/authoredtypes"
)

// TestShimAuditTypeFlowAndIOErrors verifies Go type-flow and named-type walks
// over channels, arrays, aliases and interfaces, as well as filesystem error
// reporting in runFix and runWriteBaseline.
//
//  1. Type-check synthetic upstream types containing chan, fixed array, alias
//     and interface shapes and walk them with collectGoTypeFlow and walkNamed.
//  2. Assert pointer-like named types inside chan/array/alias shapes are
//     recorded in the producer surface and discovered by walkNamed.
//  3. Call runWriteBaseline and runFix against unwritable directory targets and
//     assert errors are returned cleanly.
//
// @evidence contracts/testing.md#behavioral-verification Calls collectGoTypeFlow, walkNamed, runWriteBaseline and runFix directly over synthetic authoredtypes packages and temp-directory targets.
// @evidence contracts/testing.md#independent-expectations Pointer-like upstream named types inside chan, array, alias and interface signatures must enter the producer flow and walkNamed results, and directory-blocked remove/write targets must fail cleanly.
// @evidence contracts/testing.md#distinguishing-cases Covers chan/array/alias/interface type flow, walkNamed on chan/array, directory baseline read/write refusal and directory-blocked runFix remove and write errors.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test owned by tools/shim_audit using authoredtypes and t.TempDir without invoking packages.Load or external hosts.
func TestShimAuditTypeFlowAndIOErrors(t *testing.T) {
  pkgs := authoredtypes.Packages{}
  astPkg := pkgs.Check(t, defaultInternalPrefix+"ast", `
package ast
type Node struct{}
type NodeAlias = Node
type ChanOfNodes chan *Node
type ArrayOfNodes [2]*Node
type NodeInterface interface {
  Take([1]*Node) <-chan *NodeAlias
}
`)

  surface := newProducerSurface()
  for _, name := range []string{"ChanOfNodes", "ArrayOfNodes", "NodeInterface"} {
    obj := astPkg.Scope().Lookup(name)
    defaultTree.collectGoTypeFlow(obj.Type(), flowProduce, false, "op."+name, surface)
  }
  target := flowType{pkg: "ast", name: "Node"}
  if len(surface.produced[target]) == 0 {
    t.Fatalf("expected ast.Node in produced surface, got %#v", surface.produced)
  }

  seen := map[string]bool{}
  r := reachable{}
  for _, name := range []string{"ChanOfNodes", "ArrayOfNodes"} {
    obj := astPkg.Scope().Lookup(name)
    defaultTree.walkNamed(obj.Type().Underlying(), r, func(ps, tn string, exported bool) {
      if exported {
        seen[ps+"."+tn] = true
      }
    })
  }
  if !seen["ast.Node"] {
    t.Errorf("walkNamed over chan/array did not visit ast.Node: %#v", seen)
  }

  dir := t.TempDir()
  // Baseline path pointing to an existing directory fails readBaseline/writeFile.
  if err := runWriteBaseline(nil, dir); err == nil {
    t.Error("runWriteBaseline(directory path) = nil, want error")
  }
  // Baseline path beneath a regular file fails os.WriteFile.
  blocker := filepath.Join(dir, "blocker")
  if err := os.WriteFile(blocker, []byte("x"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := runWriteBaseline([]finding{{kind: "FUNC", pkg: "ast", symbol: "F"}}, filepath.Join(blocker, "baseline.json")); err == nil {
    t.Error("runWriteBaseline(under regular file) = nil, want error")
  }
  // runFix surfaces os.Remove error when an obsolete enums_gen.go path is a non-empty directory,
  // and os.WriteFile error when a generated enums_gen.go target is a directory.
  shimRoot := filepath.Join(dir, "shims")
  astDir := filepath.Join(shimRoot, "ast")
  enumBlocker := filepath.Join(astDir, "enums_gen.go")
  if err := os.MkdirAll(enumBlocker, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(enumBlocker, "keep"), []byte("x"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := runFix(nil, shimRoot); err == nil {
    t.Error("runFix(obsolete enums_gen.go is non-empty dir) = nil, want error")
  }
  if err := runFix([]finding{{kind: "ENUM", pkg: "ast", symbol: "KindExample"}}, shimRoot); err == nil {
    t.Error("runFix(target enums_gen.go is dir) = nil, want error")
  }
}
