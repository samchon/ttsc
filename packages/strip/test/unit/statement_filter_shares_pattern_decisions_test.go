package strip_test

import (
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestStatementFilterSharesPatternDecisions verifies that protecting inference
// does not require matching the list twice (#3145).
//
//  1. Count allocations for a long callee under a single exact pattern.
//  2. Compare an untouched list with one pass of a long wildcard matcher,
//     with and without a pending checker.
//  3. Remove sparse and dense calls. The checker must see the original list
//     before compaction, and the retained entries must stay in order.
//
// @evidence contracts/testing.md#behavioral-verification The unit drives the driver's matcher and list filter over synthetic call expressions.
// @evidence contracts/testing.md#independent-expectations A single exact comparison needs no heap buffer. A long wildcard falls outside the local buffer. Require a measurable cost for one pass before comparing the filter to it.
// @evidence contracts/testing.md#distinguishing-cases Deep and shallow names, the bare last name, a wrong root, a nonmatching tail, retained neighbours and a late arguments reference separate the work and ordering requirements.
// @evidence contracts/testing.md#execution-ownership The unit owns one syntax factory and all lists. It uses allocation counts without clocks, files or processes.
func TestStatementFilterSharesPatternDecisions(t *testing.T) {
  factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
  call := func(name string, args ...*shimast.Node) *shimast.Node {
    parts := strings.Split(name, ".")
    callee := factory.NewIdentifier(parts[0])
    for _, part := range parts[1:] {
      callee = factory.NewPropertyAccessExpression(callee, nil, factory.NewIdentifier(part), shimast.NodeFlagsNone)
    }
    expr := factory.NewCallExpression(callee, nil, nil, factory.NewNodeList(args), shimast.NodeFlagsNone)
    return factory.NewExpressionStatement(expr)
  }
  rewriter := func(pattern string) *stripRewriter {
    result, err := stripParseStrip(map[string]any{"calls": []any{pattern}})
    if err != nil {
      t.Fatal(err)
    }
    return result
  }
  deep := "service." + strings.Repeat("child.", 64) + "log"
  long := call(deep)
  exact := rewriter(deep)
  if !stripShouldStripStatement(long, exact) ||
    stripShouldStripStatement(call("other."+deep), exact) ||
    stripShouldStripStatement(call(deep+".other"), exact) ||
    stripShouldStripStatement(call("log"), exact) ||
    stripShouldStripStatement(call(strings.Replace(deep, "service", "other", 1)), exact) {
    t.Fatal("exact pattern lost its full callee")
  }
  if n := testing.AllocsPerRun(20, func() { stripShouldStripStatement(long, exact) }); n != 0 {
    t.Errorf("exact match allocated a callee buffer: %.0f", n)
  }

  // Short patterns keep only a bounded prefix in the local buffer (#3272).
  // Make the wildcard itself deep enough to expose a second pass.
  miss := rewriter("service." + strings.Repeat("child.", 16) + "other.*")
  unchanged := factory.NewNodeList(slices.Repeat([]*shimast.Node{long}, 32))
  once := testing.AllocsPerRun(20, func() {
    for _, stmt := range unchanged.Nodes {
      stripShouldStripStatement(stmt, miss)
    }
  })
  if once == 0 {
    t.Fatal("the wildcard probe cannot distinguish a repeated pass")
  }
  for _, check := range []func(){nil, func() { t.Fatal("unmatched call requested a checker") }} {
    miss.check = check
    filtered := testing.AllocsPerRun(20, func() { stripFilterStatements(unchanged, miss) })
    if filtered > once {
      t.Errorf("list repeated pattern work: %.0f allocations for one pass of %.0f, pending checker: %t", filtered, once, check != nil)
    }
    if len(unchanged.Nodes) != 32 {
      t.Fatal("unrelated call disappeared")
    }
  }

  wildcard := rewriter("console.*")
  dense := slices.Repeat([]*shimast.Node{call("console.log")}, 512)
  batch := factory.NewNodeList(slices.Clone(dense))
  if n := testing.AllocsPerRun(20, func() {
    batch.Nodes = batch.Nodes[:len(dense)]
    copy(batch.Nodes, dense)
    stripFilterStatements(batch, wildcard)
  }); n != 0 || len(batch.Nodes) != 0 {
    t.Errorf("dense removal left %d statements and allocated %.0f times", len(batch.Nodes), n)
  }

  keep := call("keep")
  for i := 1; i < len(dense); i += 2 {
    dense[i] = keep
  }
  if n := testing.AllocsPerRun(20, func() {
    batch.Nodes = batch.Nodes[:len(dense)]
    copy(batch.Nodes, dense)
    stripFilterStatements(batch, wildcard)
  }); n != 0 || len(batch.Nodes) != len(dense)/2 {
    t.Errorf("alternating removal left %d statements and allocated %.0f times", len(batch.Nodes), n)
  }
  for _, stmt := range batch.Nodes {
    if stmt != keep {
      t.Fatal("alternating removal kept a matched call")
    }
  }

  for _, count := range []int{1, 40} {
    first, last := call("keep"), call("console")
    original := []*shimast.Node{first}
    for i := 0; i < count; i++ {
      original = append(original, call("console.debug"))
    }
    original = append(original, long, call("console.log", factory.NewIdentifier("arguments")), last)
    storage := slices.Clone(original)
    list := factory.NewNodeList(storage)
    checks := 0
    wildcard.check = func() {
      checks++
      if !slices.Equal(list.Nodes, original) {
        t.Error("checker observed a compacted list")
      }
    }
    stripFilterStatements(list, wildcard)
    if checks != 1 || !slices.Equal(list.Nodes, []*shimast.Node{first, long, last}) {
      t.Fatalf("removed %d calls: checks=%d survivors=%d", count, checks, len(list.Nodes))
    }
    for _, stale := range storage[len(list.Nodes):] {
      if stale != nil {
        t.Fatal("discarded statement retained")
      }
    }
  }
}
