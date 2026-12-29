package linthost

import (
  "fmt"
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestReactHookFunctionsCollectedOncePerFile verifies the functions of a file,
// with their JSX and their early returns, are read once for all of its Hooks.
//
// `react/rules-of-hooks` once read the body of the function around each Hook for
// JSX, and each statement in front of the Hook for a `return`. A component with n
// Hooks so read its statements n times.
//
//  1. Build files whose component holds 5, 50 and 500 Hooks behind a return.
//  2. Run the rule with two others of the family and require a finding for
//     every Hook, then verify on each file that one shared fileMemo populates
//     reactHooksFunctionsKey once and keeps the same map pointer across all
//     Hooks and rules (and reuses a pre-seeded sentinel map).
//
// @evidence contracts/testing.md#behavioral-verification The engine reports each of the 555 Hooks and shared fileMemo pointer/sentinel checks prove the function table is collected once per file without production counters.
// @evidence contracts/testing.md#independent-expectations Each authored Hook stands behind a conditional return, which fixes the finding count, and memoized function tables must retain one map identity across every Hook and family rule.
// @evidence contracts/testing.md#distinguishing-cases The number of Hooks grows a hundredfold across three files and three rules while the function-table map pointer never changes, and a pre-seeded sentinel distinguishes reuse from recomputation.
// @evidence contracts/testing.md#execution-ownership TestReactHookFunctionsCollectedOncePerFile parses in memory and needs no Program, global counter, or React installation.
func TestReactHookFunctionsCollectedOncePerFile(t *testing.T) {
  hooks := 0
  var files []*shimast.SourceFile
  for _, count := range []int{5, 50, 500} {
    source := "function App(props) {\n  if (props.a) return null;\n" +
      strings.Repeat("  useThing();\n", count) + "  return <div />;\n}\n"
    files = append(files, parseTSXFile(t, fmt.Sprintf("/virtual/hooks-%d.tsx", count), source))
    hooks += count
  }
  engine := NewEngine(RuleConfig{
    "react/rules-of-hooks":      SeverityError,
    "react/immutability":        SeverityError,
    "react/set-state-in-render": SeverityError,
  })
  engine.SetSerial(true)

  if findings := engine.Run(files, nil); len(findings) != hooks {
    t.Errorf("%d findings, want one for each of the %d Hooks", len(findings), hooks)
  }

  rulesOfHooks := LookupRule("react/rules-of-hooks")
  immutability := LookupRule("react/immutability")
  setState := LookupRule("react/set-state-in-render")
  for _, sf := range files {
    memo := &fileMemo{}
    ctxHooks := &Context{File: sf, Severity: SeverityError, rule: rulesOfHooks, fileMemo: memo, collect: func(*Finding) {}}
    ctxImm := &Context{File: sf, Severity: SeverityError, rule: immutability, fileMemo: memo, collect: func(*Finding) {}}
    ctxSet := &Context{File: sf, Severity: SeverityError, rule: setState, fileMemo: memo, collect: func(*Finding) {}}
    var firstPtr uintptr
    forEachFileNode(ctxHooks, shimast.KindCallExpression, func(node *shimast.Node) {
      rulesOfHooks.Check(ctxHooks, node)
      cached, ok := ctxHooks.fileValue(reactHooksFunctionsKey{})
      if !ok {
        t.Fatalf("%s: reactHooksFunctionsKey not populated", sf.FileName())
      }
      ptr := reflect.ValueOf(cached).Pointer()
      if firstPtr == 0 {
        firstPtr = ptr
      } else if ptr != firstPtr {
        t.Fatalf("%s: reactHooksFunctionsKey map recomputed across Hook calls", sf.FileName())
      }
    })
    immutability.Check(ctxImm, sf.AsNode())
    setState.Check(ctxSet, sf.AsNode())
    if cached, _ := ctxImm.fileValue(reactHooksFunctionsKey{}); reflect.ValueOf(cached).Pointer() != firstPtr {
      t.Fatalf("%s: sibling react-hooks rules recomputed function table", sf.FileName())
    }
    sentinel := map[*shimast.Node]*reactHooksFunction{}
    seeded := &Context{File: sf, fileMemo: &fileMemo{values: map[any]any{reactHooksFunctionsKey{}: sentinel}}}
    if got := newReactHooksAnalyzer(seeded).functions; reflect.ValueOf(got).Pointer() != reflect.ValueOf(sentinel).Pointer() {
      t.Fatalf("%s: newReactHooksAnalyzer ignored pre-seeded fileMemo table", sf.FileName())
    }
  }
}
