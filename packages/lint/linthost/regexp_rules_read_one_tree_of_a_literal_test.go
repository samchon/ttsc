package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRegexpRulesReadOneTreeOfALiteral verifies the rules that visit a regular
// expression literal read one syntax tree of it.
//
// Each rule once parsed the literal for itself, so a literal was parsed as often
// as rules about its groups, classes and flags were on.
//
//  1. Check a literal with one rule and require its report and a tree in the
//     memo of the walk.
//  2. Empty that tree and require silence, which a rule that parses for itself
//     would break.
//  3. Check another literal, then the first again, and require both reports,
//     because the memo keeps the last literal only.
//
// @evidence contracts/testing.md#behavioral-verification Registered rules run over the parsed literals and their own reports are counted.
// @evidence contracts/testing.md#independent-expectations Each authored literal breaks one rule by the documentation of eslint-plugin-regexp.
// @evidence contracts/testing.md#distinguishing-cases The emptied tree separates a shared tree from a second parse, and the second literal a memo by node from one that answers for every literal.
// @evidence contracts/testing.md#execution-ownership A virtual file and direct rule calls need no Program, checker or process.
func TestRegexpRulesReadOneTreeOfALiteral(t *testing.T) {
  runBesideOthers(t)
  file := parseTSFile(t, "/virtual/regexp.ts", "a = /(?:)/;\nb = /()/;\n")
  literals := newFileNodes(file).ofKind(shimast.KindRegularExpressionLiteral)
  if len(literals) != 2 {
    t.Fatalf("found %d literals, want 2", len(literals))
  }
  memo := &fileMemo{}
  expect := func(step, name string, node *shimast.Node, want int) {
    t.Helper()
    rule, got := LookupRule(name), 0
    if rule == nil {
      t.Fatalf("no rule %s", name)
    }
    rule.Check(&Context{
      File:     file,
      Severity: SeverityError,
      rule:     rule,
      collect:  func(*Finding) { got++ },
      fileMemo: memo,
    }, node)
    if got != want {
      t.Errorf("%s: %s reported %d times, want %d", step, name, got, want)
    }
  }

  expect("first literal", "regexp/no-empty-group", literals[0], 1)
  parts, ok := parseRegexpLiteralParts(&Context{File: file, fileMemo: memo}, literals[0])
  if !ok || parts.parsed.tree == nil {
    t.Fatal("the rule left no tree for its siblings")
  }
  parts.parsed.tree = nil
  expect("emptied tree", "regexp/no-empty-group", literals[0], 0)
  expect("second literal", "regexp/no-empty-capturing-group", literals[1], 1)
  expect("first literal again", "regexp/no-empty-group", literals[0], 1)
}
