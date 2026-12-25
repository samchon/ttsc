//go:build !js || !wasm

package linthost

import (
  "os"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// changingReadRule makes a second observation after an edit in the first check.
type changingReadRule struct {
  readsSourcesRule
}

func (r changingReadRule) Check(ctx *publicrule.ProjectContext) {
  *r.runs++
  path := filepath.Join(r.root, "note.ts")
  if _, err := ctx.Inputs.ReadFile(path); err != nil {
    panic(err)
  }
  if *r.runs == 1 {
    if err := os.WriteFile(path, []byte("second"), 0o644); err != nil {
      panic(err)
    }
  }
  if _, err := ctx.Inputs.ReadFile(path); err != nil {
    panic(err)
  }
}

// TestProjectResultRejectsConflictingReads verifies that a finished check
// cannot publish a result from conflicting answers (#3208).
//
//  1. Change one input between two reads in the first check.
//  2. Report no changes and require another check with stable answers.
//  3. Repeat the empty report and reuse just the stable result.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs an eligible project rule and decides whether its next evaluation may reuse the result.
// @evidence contracts/testing.md#independent-expectations The first pair of observations differs. The second pair agrees. The rule must therefore run twice across three cycles.
// @evidence contracts/testing.md#distinguishing-cases No notification forces a replay. Accepting any completed result gives one run and rejecting all repeated reads gives three.
// @evidence contracts/testing.md#execution-ownership The rule writes only a temporary input. The unit owns its registry, sources and result store.
func TestProjectResultRejectsConflictingReads(t *testing.T) {
  root := realProjectPath(t.TempDir())
  writeFile(t, filepath.Join(root, "note.ts"), "first")
  runs := 0
  rule := changingReadRule{readsSourcesRule{root: root, runs: &runs}}
  engine := contributedRegistry(t, nil, rule).newEngine(RuleConfig{rule.Name(): SeverityError}, false)
  files := []*shimast.SourceFile{parseTSFile(t, filepath.Join(root, "main.ts"), "export {};")}
  results := &projectResults{}
  for cycle, want := range []int{1, 2, 2} {
    results.follow(true, nil)
    findings := engine.evaluateProjectCycle(&projectEvaluation{
      identity: publicrule.ProjectIdentity{PhysicalProjectRoot: root},
      files:    files,
      results:  results,
    }).finalize()
    if len(findings) != 0 {
      t.Fatalf("cycle %d: %v", cycle, findings)
    }
    if runs != want {
      t.Fatalf("cycle %d ran the rule %d times, want %d", cycle, runs, want)
    }
  }
}
