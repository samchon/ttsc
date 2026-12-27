//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

type firstSourceRule struct{ readsSourcesRule }

func (r firstSourceRule) Check(ctx *publicrule.ProjectContext) {
  *r.runs++
  ctx.Report(filepath.Base(string(ctx.Sources[0].FileName())))
}

func (firstSourceRule) ReuseProjectState(state any, changes publicrule.ProjectSourceChanges) (any, bool) {
  return state, len(changes.Entered)+len(changes.Left)+len(changes.Replaced) == 0
}

// TestProjectResultsRespectSourceOrder verifies a rule can depend on which
// source the compiler supplies first (#3571).
//
//  1. Run a rule reporting the first file and repeat with the same sources.
//  2. Reverse the trees without changing either one and repeat again.
//
// @evidence contracts/testing.md#behavioral-verification The resident engine evaluates the rule and publishes its retained findings.
// @evidence contracts/testing.md#independent-expectations The first supplied file determines the message. A repeated order needs no new Check.
// @evidence contracts/testing.md#distinguishing-cases A pure permutation keeps both the source set and the exact tree pointers.
// @evidence contracts/testing.md#execution-ownership An isolated registry runs over two in-memory syntax trees in the Go unit process.
func TestProjectResultsRespectSourceOrder(t *testing.T) {
  root := memoryProjectRoot(t)
  runs := 0
  rule := firstSourceRule{readsSourcesRule{root: root, runs: &runs}}
  engine := contributedRegistry(t, nil, rule).newEngine(RuleConfig{rule.Name(): SeverityError}, false)
  results := &projectResults{}
  a := parseTSFile(t, filepath.Join(root, "a.ts"), "export {};")
  b := parseTSFile(t, filepath.Join(root, "b.ts"), "export {};")
  check := func(first, second *shimast.SourceFile, want string, checks int) {
    t.Helper()
    findings := engine.evaluateProjectCycle(&projectEvaluation{
      identity: publicrule.ProjectIdentity{PhysicalProjectRoot: root},
      files:    []*shimast.SourceFile{first, second},
      results:  results,
    }).finalize()
    if len(findings) != 1 {
      t.Fatalf("got %d findings, want one", len(findings))
    }
    if got := findings[0].Message; got != want {
      t.Fatalf("project result ignored source order: got %s, want %s", got, want)
    }
    if runs != checks {
      t.Fatalf("ran %d checks, want %d", runs, checks)
    }
  }
  check(a, b, "a.ts", 1)
  check(a, b, "a.ts", 1)
  check(b, a, "b.ts", 2)
  check(b, a, "b.ts", 2)
}
