package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestUnicornConsistentFunctionScopingReadsOnlyTheReferencesInside verifies a
// function is judged by its own references, not by those of the whole file.
//
// The rule compared every reference of the file for each nested function, so a
// file of callbacks cost the product of both numbers (#2537).
//
//  1. Count the references of each function of a file with functions before,
//     inside and behind each other.
//  2. Require only its own references for each, nested ones included.
//  3. Require that a scope is recorded as a user of what it reads directly, and
//     not of what only a function in it reads.
//  4. Give the rule an empty node list. Require silence, because a rule that
//     walks for itself reports the movable function.
//
// @evidence contracts/testing.md#behavioral-verification The rule's analysis runs with the checker of an in-memory Program, and the references it hands out are counted.
// @evidence contracts/testing.md#independent-expectations The authored source names each reference once, so the counts follow from the text.
// @evidence contracts/testing.md#distinguishing-cases References in front of and behind a function expose a range that is too wide, the nested function one that is too short.
// @evidence contracts/testing.md#execution-ownership One in-memory Program serves direct calls, without a process.
func TestUnicornConsistentFunctionScopingReadsOnlyTheReferencesInside(t *testing.T) {
  root := memoryProjectRoot(t)
  program, diagnostics, err := loadMemoryProgram(t, root, map[string]string{
    "tsconfig.json": lintProjectConfig(t, "main.ts"),
    "src/main.ts": `export const a = 1;
export const b = [a, a, a];
export function first() {
  function second() {
    return a;
  }
  return [b, second];
}
export function third() {
  return [a, b];
}
export const c = [a, a, a];
`,
  }, loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
  if program != nil {
    defer program.close()
  }
  if err != nil || len(diagnostics) != 0 || program == nil || program.checker == nil {
    t.Fatalf("loadProgram: %v %+v", err, diagnostics)
  }

  file := program.userSourceFiles()[0]
  ctx := &Context{File: file, Checker: program.checker, fileMemo: &fileMemo{}}
  analysis := newUnicornConsistentFunctionScopingAnalysis(ctx)
  functions := map[string]*shimast.Node{}
  forEachFileNode(ctx, shimast.KindFunctionDeclaration, func(node *shimast.Node) {
    functions[identifierText(node.Name())] = node
  })
  for name, want := range map[string]int{"first": 3, "second": 1, "third": 2} {
    if got := len(analysis.inside(functions[name])); got != want {
      t.Errorf("%s holds %d references, want %d", name, got, want)
    }
  }
  if got := len(analysis.references); got != 11 {
    t.Errorf("the file holds %d references, want 11", got)
  }

  read := analysis.inside(functions["second"])[0].symbol
  for name, want := range map[string]bool{"first": false, "second": true, "third": true} {
    if _, got := analysis.uses[unicornConsistentFunctionScopingUse{symbol: read, scope: functions[name]}]; got != want {
      t.Errorf("%s reads the constant directly: %v, want %v", name, got, want)
    }
  }

  rule := LookupRule(unicornConsistentFunctionScopingRuleName)
  for _, nodes := range []*fileNodes{newFileNodes(file), {}} {
    reports := 0
    rule.Check(&Context{
      File:     file,
      Checker:  program.checker,
      Severity: SeverityError,
      rule:     rule,
      collect:  func(*Finding) { reports++ },
      fileMemo: &fileMemo{values: map[any]any{fileNodesKey{}: nodes}},
    }, file.AsNode())
    want := 1
    if len(nodes.lists) == 0 {
      want = 0
    }
    if reports != want {
      t.Errorf("%d reports from %d kinds of nodes, want %d", reports, len(nodes.lists), want)
    }
  }
}
