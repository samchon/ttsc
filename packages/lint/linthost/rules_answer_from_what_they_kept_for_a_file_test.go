package linthost

import (
  "path/filepath"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRulesAnswerFromWhatTheyKeptForAFile verifies seven rules compute what they
// need to know about a file or a manifest once, and answer every node from it.
//
// Each of these answers takes a pass over the file, its symbols or the disk. A
// rule that computed it per node would still report the same findings, only in a
// time that grows with the square of the file.
//
//  1. Check a source with the rule and require its reports.
//  2. Change the kept value and require the reports that follow from the changed
//     value. A rule that computes it again would repeat the first ones.
//  3. Change the manifest of a Storybook within one cycle and require the first
//     answer, and the new one in the next cycle.
//
// @evidence contracts/testing.md#behavioral-verification Registered rules run over parsed or checked files and their own reports are counted before and after the kept value changed.
// @evidence contracts/testing.md#independent-expectations Each source breaks or keeps its rule by the rule's documented policy, and the changed value states the opposite.
// @evidence contracts/testing.md#distinguishing-cases The two counts of a row differ, which tells a rule that reads the kept value from one that computes it again.
// @evidence contracts/testing.md#execution-ownership In-memory projects, one temporary manifest and direct rule calls need no process.
func TestRulesAnswerFromWhatTheyKeptForAFile(t *testing.T) {
  fixed := func(value any) func(any) any { return func(any) any { return value } }
  for _, row := range []struct {
    rule, source string
    key          func(*shimast.SourceFile) any
    change       func(any) any
    first, after int
  }{
    {
      rule: "typescript/no-mixed-enums", source: "export enum A { B, C = 'd' }",
      key:    func(*shimast.SourceFile) any { return mixedEnumMembersKey{} },
      change: fixed(map[*shimast.Node][]*shimast.Node{}), first: 1, after: 0,
    },
    {
      rule: "typescript/prefer-function-type", source: "interface A { (): void } interface A { (b: string): string }",
      key:    func(file *shimast.SourceFile) any { return mergedTypesKey{file.AsNode()} },
      change: fixed(map[string]int{}), first: 0, after: 2,
    },
    {
      rule: "typescript/consistent-type-imports", source: "import { A } from './a'; export let b: A;",
      key:    func(*shimast.SourceFile) any { return importedNameUsesKey{} },
      change: fixed(map[string]importedNameUse{}), first: 1, after: 0,
    },
    {
      rule: "typescript/consistent-indexed-object-style", source: "export type A = { [key: string]: B }; type B = A[];",
      key:    func(*shimast.SourceFile) any { return typeAliasesByNameKey{} },
      change: fixed(map[string][]*shimast.Node{}), first: 0, after: 1,
    },
    {
      rule: "typescript/prefer-readonly", source: "export class A { private b = 1; c() { return this.b++; } }",
      key:    func(*shimast.SourceFile) any { return preferReadonlyWritesKey{} },
      change: fixed(map[*shimast.Node]preferReadonlyWrite{}), first: 0, after: 1,
    },
    {
      rule: "typescript/no-deprecated", source: "/** @deprecated Use c. */\nexport const a = 1;\nexport const b = a;",
      key: func(*shimast.SourceFile) any { return deprecatedTagsKey{} },
      change: func(kept any) any {
        tags := map[*shimast.Symbol]*shimast.Node{}
        for symbol := range kept.(map[*shimast.Symbol]*shimast.Node) {
          tags[symbol] = nil
        }
        return tags
      }, first: 1, after: 0,
    },
  } {
    t.Run(row.rule, func(t *testing.T) {
      program, diagnostics, err := loadMemoryProgram(t, memoryProjectRoot(t), map[string]string{
        "tsconfig.json": lintProjectConfig(t, "main.ts"),
        "src/main.ts":   row.source,
      }, loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
      if program != nil {
        defer program.close()
      }
      if err != nil || len(diagnostics) != 0 || program == nil || program.checker == nil {
        t.Fatalf("loadProgram: %v %+v", err, diagnostics)
      }
      rule, file, memo := LookupRule(row.rule), program.userSourceFiles()[0], &fileMemo{}
      reports := func() int {
        count := 0
        ctx := &Context{
          File: file, Checker: program.checker, Severity: SeverityError, rule: rule, fileMemo: memo,
          collect: func(*Finding) { count++ },
        }
        walkDescendants(file.AsNode(), func(node *shimast.Node) {
          if slices.Contains(rule.Visits(), node.Kind) {
            rule.Check(ctx, node)
          }
        })
        return count
      }
      if got := reports(); got != row.first {
        t.Fatalf("%s reports %d times, want %d", row.rule, got, row.first)
      }
      kept, ok := memo.values[row.key(file)]
      if !ok {
        t.Fatalf("%s kept nothing for the file", row.rule)
      }
      memo.values[row.key(file)] = row.change(kept)
      if got := reports(); got != row.after {
        t.Errorf("%s reports %d times from the changed value, want %d: it computed the value again", row.rule, got, row.after)
      }
    })
  }

  root := t.TempDir()
  manifest, rule := filepath.Join(root, "package.json"), LookupRule("storybook/no-uninstalled-addons")
  missing := func(cycle *cycleMemo) int {
    count := 0
    file := parseTSFile(t, filepath.Join(root, "main.ts"), "export default { addons: ['@storybook/addon-a11y'] };\n")
    rule.Check(&Context{
      File: file, Severity: SeverityError, rule: rule, fileMemo: &fileMemo{}, cycleMemo: cycle,
      collect: func(*Finding) { count++ },
    }, file.AsNode())
    return count
  }
  cycle := &cycleMemo{}
  writeFile(t, manifest, `{"dependencies":{"react":"1"}}`)
  first := missing(cycle)
  writeFile(t, manifest, `{"dependencies":{"@storybook/addon-a11y":"1"}}`)
  if second := missing(cycle); first != 1 || second != 1 {
    t.Errorf("the addon is missing %d times, then %d times in one cycle, want 1 from the first manifest", first, second)
  }
  if next := missing(&cycleMemo{}); next != 0 {
    t.Errorf("the next cycle reports %d missing addons, want the new manifest", next)
  }
}
