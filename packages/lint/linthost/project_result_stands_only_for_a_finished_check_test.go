//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// readsSourcesRule reads one source file by path and lists one directory,
// neither through its population.
type readsSourcesRule struct {
  root string
  runs *int
}

func (readsSourcesRule) Name() string                 { return "project-test/reads-sources" }
func (readsSourcesRule) NeedsTypeChecker() bool       { return false }
func (readsSourcesRule) UsesProjectInputReader() bool { return true }

func (r readsSourcesRule) Check(ctx *publicrule.ProjectContext) {
  *r.runs++
  note, err := ctx.Inputs.ReadFile(filepath.Join(r.root, "note.ts"))
  if err != nil {
    panic(err)
  }
  if strings.Contains(string(note), "interrupt") {
    panic("interrupted")
  }
  if _, err := ctx.Inputs.ReadDir(filepath.Join(r.root, "listed")); err != nil {
    panic(err)
  }
}

func (readsSourcesRule) ReuseProjectState(state any, changes publicrule.ProjectSourceChanges) (any, bool) {
  for _, source := range changes.Replaced {
    if strings.HasSuffix(source.FileName, "/volatile.ts") {
      panic("the rule cannot judge this file")
    }
  }
  return state, true
}

// TestProjectResultStandsOnlyForAFinishedCheck verifies that a kept project
// result gives way to a source file the rule read by path, to a Check that did
// not finish and to a rule that fails while it judges a change.
//
//  1. Check once, then name a source no read can depend on.
//  2. Edit the source the rule read, and add one to the directory it listed.
//     The watcher certifies both as source files.
//  3. Interrupt the Check and repeat the request without a change.
//  4. Replace a file for which ReuseProjectState panics.
//
// @evidence contracts/testing.md#behavioral-verification The engine evaluates a registered project rule over results kept between cycles.
// @evidence contracts/testing.md#independent-expectations The rule counts its own runs, and what each step touches decides whether one is due.
// @evidence contracts/testing.md#distinguishing-cases The certified source outside the reads separates the two sources inside them, and the cycle after each repeated Check separates a kept result from a dropped one.
// @evidence contracts/testing.md#execution-ownership One registered rule that ends with the test, three files on disk and no Program.
func TestProjectResultStandsOnlyForAFinishedCheck(t *testing.T) {
  root := realProjectPath(t.TempDir())
  note, listed := filepath.Join(root, "note.ts"), filepath.Join(root, "listed", "one.ts")
  writeFile(t, note, "export {};\n")
  writeFile(t, listed, "export {};\n")

  runs := 0
  rule := readsSourcesRule{root: root, runs: &runs}
  adapter, err := inspectProjectContributor(rule)
  if err != nil {
    t.Fatal(err)
  }
  registeredProjectRules[rule.Name()] = adapter
  t.Cleanup(func() { delete(registeredProjectRules, rule.Name()) })

  engine := NewEngine(RuleConfig{rule.Name(): SeverityError})
  source := func(name string) *shimast.SourceFile {
    return parseTSFile(t, filepath.Join(root, name), "export {};\n")
  }
  main, volatile := source("main.ts"), source("volatile.ts")
  results := &projectResults{}
  cycle := func(step string, want int, message string, changed ...string) {
    t.Helper()
    before := runs
    results.follow(true, changed)
    findings := engine.evaluateProjectCycle(&projectEvaluation{
      identity: publicrule.ProjectIdentity{PhysicalProjectRoot: root},
      files:    []*shimast.SourceFile{main, volatile},
      results:  results,
    }).finalize()
    if runs-before != want {
      t.Fatalf("%s: the rule ran %d times, want %d", step, runs-before, want)
    }
    if (message == "") != (len(findings) == 0) || (message != "" && !strings.Contains(findings[0].Message, message)) {
      t.Fatalf("%s: findings = %v, want %q", step, findings, message)
    }
  }

  cycle("the first check", 1, "")
  cycle("a source outside the reads", 0, "", filepath.Join(root, "main.ts"))
  if results.replays != 0 {
    t.Fatal("a source outside the reads repeated them")
  }
  writeFile(t, note, "export const note = 1;\n")
  cycle("the source the rule read", 1, "", note)
  cycle("nothing after it", 0, "")
  entered := filepath.Join(root, "listed", "two.ts")
  writeFile(t, entered, "export {};\n")
  cycle("a source in the listed directory", 1, "", entered)
  cycle("nothing after it", 0, "")

  writeFile(t, note, "// interrupt\n")
  cycle("an interrupted check", 1, "interrupted", note)
  cycle("the same request again", 1, "interrupted")
  writeFile(t, note, "export {};\n")
  cycle("the check that finishes", 1, "", note)
  cycle("nothing after it", 0, "")

  volatile = source("volatile.ts")
  cycle("a change the rule fails to judge", 1, "")
  cycle("nothing after it", 0, "")
}
