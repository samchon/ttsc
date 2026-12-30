package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRegexpUselessQuantifierAndClassReportEveryDocumentedForm verifies the
// quantifiers and classes that `regexp/no-useless-quantifier` and
// `regexp/no-useless-character-class` report.
//
// The rules knew only `/a{1}/` and a class of one ASCII letter or digit. Their
// guide also names `/(?:a+|b*)?/`, `/(?:\b)+/` and every class of one member, so
// `/[.]/` and both of these passed in silence.
//
//  1. Run each rule on one literal.
//  2. Require one finding where the quantifier or the brackets change nothing.
//  3. Require silence where they change the match, and the exact fix of `{1,1}`.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on a parsed literal, and the fix is applied to its source.
// @evidence contracts/testing.md#independent-expectations ECMAScript tries a greedy `?` before its empty path, rejects an empty optional iteration and reads `\1[0]` as two tokens, so each row follows from the language.
// @evidence contracts/testing.md#distinguishing-cases Each reported form stands beside one that differs in greediness, the order of alternatives, an assertion or a neighbouring token.
// @evidence contracts/testing.md#execution-ownership Every row parses one line of text in the lint Go process without a Program.
func TestRegexpUselessQuantifierAndClassReportEveryDocumentedForm(t *testing.T) {
  const (
    silent   = "silent"
    reported = "reported"
  )
  for _, row := range []struct{ rule, literal, want string }{
    {"no-useless-quantifier", `/(?:a+|b*)?/`, reported},
    {"no-useless-quantifier", `/(?:a+b*|c*)?/`, reported},
    {"no-useless-quantifier", `/(a?)?/`, reported},
    {"no-useless-quantifier", `/(?:(?:b*)+c?)?/`, reported},
    {"no-useless-quantifier", `/(?:\b)+/`, reported},
    {"no-useless-quantifier", `/(?:^|$){2}/`, reported},
    {"no-useless-quantifier", `/(?:(?=a))+?/`, reported},
    {"no-useless-quantifier", `/(?:|)*/`, reported},
    {"no-useless-quantifier", `/(?:a{0})??/`, reported},
    {"no-useless-quantifier", `/a{1,1}b/`, `/ab/`},
    {"no-useless-quantifier", `/a{1,1}?/`, reported},
    {"no-useless-quantifier", `/a{1,2}/`, silent},
    {"no-useless-quantifier", `/a*b+c?/`, silent},
    {"no-useless-quantifier", `/(?:a|b)?/`, silent},
    // The empty alternative comes first alone, and last behind the `?`.
    {"no-useless-quantifier", `/(?:|a)?/`, silent},
    {"no-useless-quantifier", `/(?:b*|a+)?/`, silent},
    {"no-useless-quantifier", `/(?:a*?)?/`, silent},
    {"no-useless-quantifier", `/(?:a|b?)??/`, silent},
    // The quantifier makes the assertion optional.
    {"no-useless-quantifier", `/(?:\b)?/`, silent},
    {"no-useless-quantifier", `/(?:\b|(?!a))*/`, silent},
    {"no-useless-quantifier", `/(?:\ba*)?/`, silent},
    {"no-useless-quantifier", `/(?:\b|a)+/`, silent},
    {"no-useless-quantifier", `/(a)(?:\1)?/`, silent},

    {"no-useless-character-class", `/a[.]b/`, reported},
    {"no-useless-character-class", `/a[ ]b/`, reported},
    {"no-useless-character-class", "/[\u00e9]/", reported},
    {"no-useless-character-class", `/[\n]/`, reported},
    {"no-useless-character-class", `/[\d]/`, reported},
    {"no-useless-character-class", `/[a-a]/`, reported},
    {"no-useless-character-class", `/[\p{L}]/u`, reported},
    {"no-useless-character-class", "/[\U0001F44D]/u", reported},
    {"no-useless-character-class", `/(a)b[0]/`, reported},
    {"no-useless-character-class", `/[b--[a]]/v`, reported},
    {"no-useless-character-class", `/[ab]/`, silent},
    {"no-useless-character-class", `/[a-b]/`, silent},
    {"no-useless-character-class", `/[^a]/`, silent},
    {"no-useless-character-class", `/[=]/`, silent},
    {"no-useless-character-class", `/\[a]/`, silent},
    {"no-useless-character-class", `/[\b]/`, silent},
    {"no-useless-character-class", `/[\1]/`, silent},
    {"no-useless-character-class", "/[\U0001F44D]/", silent},
    {"no-useless-character-class", `/[\ud83d]\udc4d/u`, silent},
    // Without the brackets, the member would join the token beside it.
    {"no-useless-character-class", `/(a)\1[0]/`, silent},
    {"no-useless-character-class", `/\x4[1]/`, silent},
    {"no-useless-character-class", `/a{2[,]}/`, silent},
    {"no-useless-character-class", `/[\x]41/`, silent},
    {"no-useless-character-class", `/\\x4[1]/`, reported},
  } {
    source := "const value = " + row.literal + ";\n"
    rule := "regexp/" + row.rule
    findings := NewEngine(RuleConfig{rule: SeverityError}).Run([]*shimast.SourceFile{parseTS(t, source)}, nil)
    if row.want == silent {
      if len(findings) != 0 {
        t.Errorf("%s reports %s", rule, row.literal)
      }
      continue
    }
    if len(findings) != 1 {
      t.Errorf("%s has %d findings for %s, want 1", rule, len(findings), row.literal)
      continue
    }
    want := row.want
    if want == reported {
      want = row.literal
    }
    if fixed, _ := applyFindingFixesToText(source, findings); fixed != "const value = "+want+";\n" {
      t.Errorf("%s turns %s into %q, want %s", rule, row.literal, fixed, want)
    }
  }
}
