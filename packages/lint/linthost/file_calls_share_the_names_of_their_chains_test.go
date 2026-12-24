package linthost

import (
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestFileCallsShareTheNamesOfTheirChains verifies the cost of the chains of a
// file grows with its calls, and that each call still gets its own names.
//
// Each callee of a long chain was once read down to its start, so n calls copied
// n*n/2 names (#2952).
//
//  1. Read a chain of two thousand calls. Require the names of each call and
//     few arrays behind them all.
//  2. Append to a visited chain. Require the names of the others unchanged.
//  3. Read calls inside of arguments and brackets, which are no part of the
//     callee that comes before them.
//  4. Ask for the start of a callee behind type assertions.
//
// @evidence contracts/testing.md#behavioral-verification forEachFileCall visits the calls of parsed sources, and the chain each visitor receives is compared.
// @evidence contracts/testing.md#independent-expectations The names are read off the authored sources by hand, and a doubling array of two thousand names moves about a dozen times.
// @evidence contracts/testing.md#distinguishing-cases A copy for each call needs two thousand arrays, an append in shared room would rename the next call, and a call in brackets stands before its neighbor without being its callee.
// @evidence contracts/testing.md#execution-ownership Virtual files are parsed and visited in this process, without a Program.
func TestFileCallsShareTheNamesOfTheirChains(t *testing.T) {
  const calls = 2000
  visit := func(source string, visit func(chain []string)) {
    ctx := &Context{File: parseTSFile(t, "/virtual/calls.ts", source), fileMemo: &fileMemo{}}
    for range 2 {
      forEachFileCall(ctx, func(_ *shimast.Node, _ *shimast.CallExpression, chain []string) { visit(chain) })
    }
  }

  arrays, visited := map[*string]bool{}, 0
  visit("a"+strings.Repeat(".m()", calls)+";\n", func(chain []string) {
    want := calls + 1 - visited%calls
    if len(chain) != want || chain[0] != "a" || slices.ContainsFunc(chain[1:], func(name string) bool { return name != "m" }) {
      t.Fatalf("call %d has a chain of %d names, want a and %d times m", visited, len(chain), want-1)
    }
    arrays[&chain[0]] = true
    visited++
    _ = append(chain, "other")
  })
  if visited != 2*calls {
    t.Errorf("visited %d calls, want %d", visited, 2*calls)
  }
  if len(arrays) > 32 {
    t.Errorf("%d arrays hold the chains of %d calls", len(arrays), calls)
  }

  var got []string
  visit("a.b(c.d()).e(f[g()].h());\nx()[y()].z();\n", func(chain []string) { got = append(got, strings.Join(chain, ".")) })
  want := []string{"a.b.e", "a.b", "c.d", "f..h", "g", "x..z", "x", "y"}
  if !slices.Equal(got, slices.Concat(want, want)) {
    t.Errorf("the chains are %q, want twice %q", got, want)
  }

  file := parseTSFile(t, "/virtual/start.ts", "(test as any)!.only`x`();\nthis.page.click();\nnew Page().first();\n")
  got = nil
  for _, statement := range file.Statements.Nodes {
    root := callChainRoot(statement.Expression())
    got = append(got, nodeText(file, root))
  }
  if want := []string{"test", "this", "new Page()"}; !slices.Equal(got, want) {
    t.Errorf("the chains start at %q, want %q", got, want)
  }
}
