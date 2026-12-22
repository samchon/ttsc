package linthost

import (
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestEngineReplaysDirectiveRanges verifies the state that range directives
// leave behind one another in one file.
//
//  1. Put the same two violations behind each directive of one long file.
//  2. Require the rules that report between it and the next directive.
//
// @evidence contracts/testing.md#behavioral-verification The engine lints the file, and its findings are read per line.
// @evidence contracts/testing.md#independent-expectations ESLint documents a directive without names as one for every rule, and a named one as an exception to the state before it.
// @evidence contracts/testing.md#distinguishing-cases Bare and named directives follow each other in every state, and a longer word, a description and a rule name that holds two hyphens are no such directive.
// @evidence contracts/testing.md#execution-ownership One virtual file needs no Program or process.
func TestEngineReplaysDirectiveRanges(t *testing.T) {
  const variable, statement = "no-var", "no-debugger"
  both := []string{statement, variable}
  rows := []struct {
    directive string
    want      []string
  }{
    {"// nothing yet", both},
    {"/* eslint-disable */", nil},
    {"/* eslint-enable no-var */", []string{variable}},
    {"/* eslint-disable no-var */", nil},
    {"/* eslint-enable no-var */", []string{variable}},
    {"/* eslint-disable */", nil},
    {"/* eslint-enable */", both},
    {"/** eslint-disable no-debugger */", []string{variable}},
    {"/* eslint-enable no-debugger */", both},
    {"/* eslint-disabled */", both},
    {"/* eslint-disable, */", both},
    {"/* eslint-disable no-var -- not no-debugger */", []string{statement}},
    {"/* eslint-enable */", both},
    {"/* eslint-disable no-var,-- not no-debugger */", []string{statement}},
    {"/* eslint-enable\n-- every rule again */", both},
    {"/* eslint-disable -- every rule */", nil},
    {"/* eslint-enable */", both},
    {"/* eslint-disable no--var */", both},
  }
  var source strings.Builder
  lines := make([]int, len(rows))
  line := 1
  for i, row := range rows {
    source.WriteString(row.directive + "\nvar value; debugger;\n")
    lines[i] = line + strings.Count(row.directive, "\n") + 1
    line = lines[i] + 1
  }
  file := parseTS(t, source.String())
  engine := NewEngine(RuleConfig{variable: SeverityError, statement: SeverityError})
  found := map[int][]string{}
  for _, finding := range normalizeRuleFindings(file, engine.Run([]*shimast.SourceFile{file}, nil)) {
    found[finding.Line] = append(found[finding.Line], finding.Rule)
  }
  for i, row := range rows {
    if got := found[lines[i]]; !slices.Equal(got, row.want) {
      t.Errorf("behind %q (line %d) report %q, want %q", row.directive, lines[i], got, row.want)
    }
  }
  // Only the last row names a rule that does not exist.
  if unknown := engine.UnknownRules(); !slices.Equal(unknown, []string{"no--var"}) {
    t.Errorf("the directives name the unknown rules %q", unknown)
  }
}
