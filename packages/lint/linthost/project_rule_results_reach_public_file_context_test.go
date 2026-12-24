package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestProjectRuleResultsReachPublicFileContext verifies a contributor file rule
// observes every project-result state after project checks complete.
//
// A missing registration is not success, and an explicit off declaration is
// different from a registered rule that was never configured. The failed rule
// deliberately reports the same message twice so this test also pins the
// cycle-scoped reporter's deterministic deduplication. A panicking project
// check remains isolated as one deterministic failed result.
//
//  1. Install failed, off, not-evaluated, panicking, and passed project rules.
//  2. Run one public file contributor after the project cycle.
//  3. Assert all six states and two detached, deterministic project findings.
//
// @evidence contracts/testing.md#behavioral-verification Real project evaluation precedes a public file contributor observing absent, off, not-evaluated, passed, failed and panicked states; inactive reporters stay inert, duplicate failure messages deduplicate, exact panic text survives and detached project findings precede the real file observation.
// @evidence contracts/testing.md#independent-expectations An authored six-name/status table defines each independent result; exact project access rejected and panic diagnostic text, three-finding order and real file observer message distinguish statuses from fabricated default results.
// @evidence contracts/testing.md#distinguishing-cases Every expected key must actually be observed; missing registration differs from registered but undeclared/off, normal failure differs from panic, and duplicate reports plus inactive attempts test deduplication and inertness.
// @evidence contracts/testing.md#execution-ownership Actual in-process Engine project/file dispatch and public Context.ProjectResult execute against fixtures in a registry of the test's own. No native registration, source producer, consumer install or transport is asserted.
func TestProjectRuleResultsReachPublicFileContext(t *testing.T) {
  const (
    absentName       = "project-test/absent"
    failedName       = "project-test/failed"
    fileRuleName     = "project-test/file-observer"
    notEvaluatedName = "project-test/not-evaluated"
    offName          = "project-test/off"
    panickedName     = "project-test/panicked"
    passedName       = "project-test/passed"
  )

  observed := map[string]publicrule.ProjectRuleResult{}
  observer := projectResultFileRuleTestDouble{
    name: fileRuleName,
    check: func(ctx *publicrule.Context) {
      for _, name := range []string{absentName, failedName, notEvaluatedName, offName, panickedName, passedName} {
        observed[name] = ctx.ProjectResult(name)
      }
      for _, name := range []string{absentName, notEvaluatedName, offName} {
        observed[name].Report("inactive result must stay inert")
      }
      ctx.Report(ctx.File.AsNode(), "file observer ran")
    },
  }
  rules := contributedRegistry(t, []publicrule.Rule{observer},
    projectRuleTestDouble{
      name: failedName,
      check: func(ctx *publicrule.ProjectContext) {
        ctx.Fail()
        ctx.Report("project access rejected")
        ctx.Report("project access rejected")
      },
    },
    projectRuleTestDouble{name: offName},
    projectRuleTestDouble{name: notEvaluatedName},
    projectRuleTestDouble{
      name: panickedName,
      check: func(*publicrule.ProjectContext) {
        panic("project check boom")
      },
    },
    projectRuleTestDouble{name: passedName},
  )

  engine := rules.newEngine(RuleConfig{
    failedName:   SeverityError,
    fileRuleName: SeverityError,
    offName:      SeverityOff,
    panickedName: SeverityError,
    passedName:   SeverityWarn,
  }, false)
  findings := engine.Run([]*shimast.SourceFile{parseTS(t, "export const value = 1;\n")}, nil)

  expected := map[string]publicrule.ProjectRuleStatus{
    absentName:       publicrule.ProjectRuleAbsent,
    failedName:       publicrule.ProjectRuleFailed,
    notEvaluatedName: publicrule.ProjectRuleNotEvaluated,
    offName:          publicrule.ProjectRuleOff,
    panickedName:     publicrule.ProjectRuleFailed,
    passedName:       publicrule.ProjectRulePassed,
  }
  for name, status := range expected {
    result, ok := observed[name]
    if got := result.Status; !ok || got != status {
      t.Fatalf("ProjectResult(%q): want %q, got %q", name, status, got)
    }
  }
  for _, name := range []string{absentName, notEvaluatedName, offName} {
    result := observed[name]
    if result.State != nil || len(result.Findings) != 0 {
      t.Fatalf("inactive ProjectResult(%q) exposed state or findings: %#v", name, result)
    }
  }
  if got := len(observed[failedName].Findings); got != 1 {
    t.Fatalf("failed result should retain one deduplicated finding, got %d", got)
  }
  panicked := observed[panickedName]
  if got := len(panicked.Findings); got != 1 || panicked.Findings[0].Message != `Project rule "project-test/panicked" panicked while checking this Program: project check boom. Report this to the rule's author.` {
    t.Fatalf("panicking result should retain one deterministic finding: %#v", panicked.Findings)
  }
  if got := len(findings); got != 3 || findings[0].File != nil || findings[0].Rule != failedName || findings[1].File != nil || findings[1].Rule != panickedName || findings[2].File == nil || findings[2].Rule != fileRuleName {
    t.Fatalf("project findings should be sorted before file findings: %#v", findings)
  }
  if observed[failedName].Findings[0].Message != "project access rejected" || findings[0].Message != "project access rejected" || findings[2].Message != "file observer ran" || findings[2].engineFailure {
    t.Fatalf("project/file callback messages or execution identity lost: %#v", findings)
  }
}
