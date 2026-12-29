package main

import (
  "slices"
  "testing"
)

// TestForwardersPassEveryArgument verifies only a call of the same compiler
// function with the same arguments covers it, and only an alias with the same
// parameters covers a type.
//
// A bridge function can mention the compiler's function and still not offer it.
// Counting one would hide the operation a plugin cannot reach.
//
//  1. Forward one function, and miss each other one in a different way.
//  2. Alias a generic type with its parameters exchanged.
//  3. Expose an enum type without its members.
//  4. Require exactly the missed names, across packages that share an import.
//
// @evidence contracts/testing.md#behavioral-verification Scans a real bridge file and analyzes it against checked compiler packages.
// @evidence contracts/testing.md#independent-expectations Each function is named after its defect, and the expected gaps are those names.
// @evidence contracts/testing.md#distinguishing-cases The covered function has the shape that each other one leaves in a single respect.
// @evidence contracts/testing.md#execution-ownership The Go unit checks sources in memory and writes one file in its own temporary folder.
func TestForwardersPassEveryArgument(t *testing.T) {
  upstream := upstreamPackages{}
  upstream.check(t, "stringutil", "package stringutil\ntype Text string\n")
  upstream.check(t, "tspath", "package tspath\nimport \"github.com/microsoft/TypeScript/tsc/internal/stringutil\"\ntype Path stringutil.Text\n")
  upstream.check(t, "core", `package core
import (
  "github.com/microsoft/TypeScript/tsc/internal/stringutil"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)
type Pair[A, B any] struct{ First A; Second B }
type Stage int
const Early Stage = 0
var _ stringutil.Text
var _ tspath.Path
func Covered(size int) int
func Assigned() int
func Both() (int, int)
func Constant() int
func Extra(int, ...int) int
func Generic[T any](value T) {}
func Pairs() Pair[int, string]
func Twice()
func Unnamed(int) int
func Unset()
func Written() int
`)
  root := t.TempDir()
  writeSource(t, root, "core/shim.go", `package core
import original "github.com/microsoft/TypeScript/tsc/internal/core"
type Swapped[B, A any] = original.Pair[A, B]
type Stage = original.Stage
func Covered(size int) int { return original.Covered(size) }
func Assigned() int { _ = original.Assigned() }
func Both() (int, int) { return original.Constant(), original.Constant() }
func Constant() int { return 1 }
func Extra(size int) int { return original.Extra(size, 1) }
func Generic[T any](value T) { original.Generic(value) }
func Twice() { original.Twice(); original.Twice() }
func Unnamed(int) int { return original.Unnamed(1) }
var Unset func()
var Written = 1
`)
  surface, err := scanShimReachable(root)
  if err != nil {
    t.Fatal(err)
  }
  public, _ := surface.enumExports()
  findings, _ := analyze(surface, upstream, public, public)
  var got []string
  for _, item := range findings {
    got = append(got, findingKey(item))
  }
  want := []string{
    "ENUM?|core|Early", "ESCAPE|core|Pair",
    "FUNC|core|Assigned", "FUNC|core|Both", "FUNC|core|Constant", "FUNC|core|Extra",
    "FUNC|core|Twice", "FUNC|core|Unnamed", "FUNC|core|Unset", "FUNC|core|Written",
  }
  if !slices.Equal(got, want) {
    t.Errorf("the gaps are %q, want %q", got, want)
  }
}
