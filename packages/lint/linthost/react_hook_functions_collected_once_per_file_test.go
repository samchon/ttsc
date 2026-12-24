package linthost

import (
  "fmt"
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
//  2. Run the rule with two others of the family and count the collections.
//  3. Require a finding for every Hook and one collection for every file.
//
// @evidence contracts/testing.md#behavioral-verification The engine reports each of the 555 Hooks while the collector of the function table runs three times.
// @evidence contracts/testing.md#independent-expectations Each authored Hook stands behind a conditional return, which the Rules of Hooks forbid, so the number of findings does not come from the table.
// @evidence contracts/testing.md#distinguishing-cases The number of Hooks grows a hundredfold between the files while the expected count stays at one for each.
// @evidence contracts/testing.md#execution-ownership TestReactHookFunctionsCollectedOncePerFile parses in memory and needs no Program or React installation.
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

  before := reactHooksCollectCount.Load()
  if findings := engine.Run(files, nil); len(findings) != hooks {
    t.Errorf("%d findings, want one for each of the %d Hooks", len(findings), hooks)
  }
  if got := reactHooksCollectCount.Load() - before; got != int64(len(files)) {
    t.Errorf("the functions were collected %d times for %d files", got, len(files))
  }
}
