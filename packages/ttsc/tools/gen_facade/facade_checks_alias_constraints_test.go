package main

import (
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/tools/bridgetypes/authoredtypes"
)

// Verifies that a preferred bridge name cannot narrow the arguments
// accepted by a generated signature (#3557).
//
//  1. Expose List through a chain restricted to comparable elements.
//  2. Require an inferred function variable for a list of slices.
//  3. Add an unrestricted alternative and require a typed forwarder.
//  4. Check both facades with a renamed dependent constraint.
//
// @evidence contracts/testing.md#behavioral-verification The generator renders both facades and the Go checker validates their declarations against the bridge.
// @evidence contracts/testing.md#independent-expectations Slices cannot satisfy comparable. Values accepts slices and Rows admits an integer slice when the element is int.
// @evidence contracts/testing.md#distinguishing-cases List wins by name alone. Strict covers only the constrained intermediate alias. Both bridges preserve equivalent constraints on Rows.
// @evidence contracts/testing.md#execution-ownership The Go unit parses and checks all three packages in memory without invoking a command.
func TestFacadeChecksAliasConstraints(t *testing.T) {
  imports := authoredtypes.Packages{}
  imports.Check(t, internalPrefix+"core", `package core
type List[T any] []T
type Chain[T any] = List[T]
type Narrow[T comparable] = List[T]
type Rows[T any, S ~[]T] []S
`)
  const declarations = `package core
import original "github.com/microsoft/TypeScript/tsc/internal/core"
type List[T comparable] = original.Chain[T]
type Strict[T comparable] = original.Narrow[T]
type Rows[E any, A ~[]E] = original.Rows[E, A]
func Keys() original.Narrow[int]
func Numbers() original.Chain[[]int]
func Plain() original.List[[]int]
func Read() original.Rows[int, []int]
`
  render := func(extra string) string {
    t.Helper()
    pkg := imports.Check(t, bridgePrefix+"core", declarations+extra)
    b := bridge{rel: "core", pkg: pkg}
    source, _, err := renderFacade(b, newAliasIndex([]bridge{b}))
    if err != nil {
      t.Fatal(err)
    }
    if !strings.Contains(string(source), "func Keys() tsccore.Strict[int]") {
      t.Errorf("lost the constrained intermediate alias\n%s", source)
    }
    if !strings.Contains(string(source), "func Read() tsccore.Rows[int, []int]") {
      t.Errorf("lost equivalent dependent constraints\n%s", source)
    }
    return string(source)
  }
  source := render("")
  if !strings.Contains(source, "var Numbers = tsccore.Numbers") || !strings.Contains(source, "var Plain = tsccore.Plain") {
    t.Fatalf("facade selected a narrowed alias for a list of slices\n%s", source)
  }
  imports.Check(t, facadePrefix+"core", source)
  source = render("type Values[E any] = original.Chain[E]\n")
  if !strings.Contains(source, "func Numbers() tsccore.Values[[]int]") || !strings.Contains(source, "func Plain() tsccore.Values[[]int]") {
    t.Fatalf("facade ignored the unrestricted alternative\n%s", source)
  }
  imports.Check(t, facadePrefix+"core", source)
}
