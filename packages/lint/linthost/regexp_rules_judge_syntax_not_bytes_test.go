package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRegexpRulesJudgeSyntaxNotBytes verifies the regexp rules tell a token
// from an escape or a literal that contains the same characters.
//
// A byte beside `|`, `(` or `{` does not say what it is. The rules once reported
// `/\(|a/` as an empty alternative and `/\u{1}/u` as a useless quantifier, and
// the fix turned the literal text of `/a{1,x}/` into the quantifier `/a+/`.
//
//  1. Run each rule on one literal.
//  2. Require silence, a finding without a fix, or the exact fixed literal.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on a parsed literal and the fix is applied to its source.
// @evidence contracts/testing.md#independent-expectations The ECMAScript grammar decides what each authored literal matches, and a fix must keep it.
// @evidence contracts/testing.md#distinguishing-cases Escaped and real delimiters, legacy and Unicode modes, literal braces and quantifiers, and finished and unfinished escapes stand side by side.
// @evidence contracts/testing.md#execution-ownership Every row parses one line of text in the lint Go process without a Program.
func TestRegexpRulesJudgeSyntaxNotBytes(t *testing.T) {
  const (
    silent   = "silent"
    reported = "reported"
  )
  for _, row := range []struct{ rule, literal, want string }{
    {"no-empty-alternative", `/\(|a/`, silent},
    {"no-empty-alternative", `/\||a/`, silent},
    {"no-empty-alternative", `/(a|\))/`, silent},
    {"no-empty-alternative", `/[|]/`, silent},
    {"no-empty-alternative", `/a|b|c/`, silent},
    {"no-empty-alternative", `/|a/`, reported},
    {"no-empty-alternative", `/a|/`, reported},
    {"no-empty-alternative", `/(a||b)/`, reported},
    {"no-empty-alternative", `/(?:|a)/`, reported},
    {"no-empty-alternative", `/(?<name>|a)/`, reported},
    {"no-empty-alternative", `/(?=a|)b/`, reported},
    {"no-empty-capturing-group", `/\()/`, silent},
    {"no-empty-capturing-group", `/[()]/`, silent},
    {"no-empty-capturing-group", `/(?:)/`, silent},
    {"no-empty-capturing-group", `/(a|)/`, silent},
    {"no-empty-capturing-group", `/a()/`, reported},
    {"no-empty-capturing-group", `/(?<name>)/`, reported},
    {"no-empty-capturing-group", `/(|)/`, reported},
    {"no-empty-group", `/()/`, silent},
    {"no-empty-group", `/[(?:)]/`, silent},
    {"no-empty-group", `/(?:a)/`, silent},
    {"no-empty-group", `/a(?:)/`, reported},
    {"no-empty-group", `/(?:|)/`, reported},
    {"no-empty-lookarounds-assertion", `/^a$\b/`, silent},
    {"no-empty-lookarounds-assertion", `/(?=a)/`, silent},
    {"no-empty-lookarounds-assertion", `/a(?!)/`, reported},
    {"no-empty-lookarounds-assertion", `/(?<=)a/`, reported},
    {"no-empty-lookarounds-assertion", `/(?<!)a/`, reported},

    // A visible character of several code points, or of two code units without the
    // `u` flag, comes apart in a class and in front of a quantifier.
    {"no-misleading-unicode-character", "/[\U0001F44D]/", reported},
    {"no-misleading-unicode-character", "/[^a\U0001F44D]/", reported},
    {"no-misleading-unicode-character", "/[\\\U0001F44D]/", reported},
    {"no-misleading-unicode-character", "/[\U0001F44D]/u", silent},
    {"no-misleading-unicode-character", "/[\U0001F44D]/v", silent},
    {"no-misleading-unicode-character", "/[\U0001F468\u200D\U0001F469]/u", reported},
    {"no-misleading-unicode-character", "/[\U0001F1EF\U0001F1F5]/u", reported},
    {"no-misleading-unicode-character", "/[A\u0301]/", reported},
    {"no-misleading-unicode-character", "/[[A\u0301]b]/v", reported},
    {"no-misleading-unicode-character", "/[\\q{A\u0301}]/v", silent},
    {"no-misleading-unicode-character", "/[\u0301A]/", silent},
    {"no-misleading-unicode-character", "/[^\u0301]/", silent},
    {"no-misleading-unicode-character", "/\\[A\u0301/", silent},
    {"no-misleading-unicode-character", "/[\\u{1f468}\\u200d\\u{1f469}]/u", silent},
    {"no-misleading-unicode-character", "/A\u0301+/", reported},
    {"no-misleading-unicode-character", "/A\u0301{2}/u", reported},
    {"no-misleading-unicode-character", "/\U0001F44D?/", reported},
    {"no-misleading-unicode-character", "/\U0001F44D?/u", silent},
    {"no-misleading-unicode-character", "/A\u0301/", silent},
    {"no-misleading-unicode-character", "/(?:A\u0301)+/", silent},
    {"no-misleading-unicode-character", "/A\u0301b+/", silent},
    {"no-misleading-unicode-character", "/\\u0041\u0301+/", silent},

    {"no-useless-quantifier", `/\u{1}/u`, silent},
    {"no-useless-quantifier", `/\u{1}/v`, silent},
    {"no-useless-quantifier", `/\u{41}b{1}/u`, `/\u{41}b/u`},
    {"no-useless-quantifier", `/[a{1}]/`, silent},
    {"no-useless-quantifier", `/[[a]\q{1}]/v`, silent},
    {"no-useless-quantifier", `/[[a]b{1}/`, `/[[a]b/`},
    {"no-useless-quantifier", `/]a{1}b/`, `/]ab/`},
    {"no-useless-quantifier", `/\{1}/`, silent},
    {"no-useless-quantifier", `/a{2{1}}/`, reported},
    {"no-useless-quantifier", `/\x4{1}a/`, reported},
    {"no-useless-quantifier", `/\u004{1}a/`, reported},
    {"no-useless-quantifier", `/\c{1}A/`, reported},
    {"no-useless-quantifier", `/\d{1}a/`, `/\da/`},
    {"no-useless-quantifier", `/\x41{1}a/`, `/\x41a/`},
    {"no-useless-quantifier", `/a{1}-/`, `/a-/`},
    {"no-useless-character-class", `/[[a-z]\[b]/v`, silent},
    {"no-useless-character-class", `/[[a-z][b]]/v`, reported},
    {"prefer-d", `/[\[0-9]/v`, silent},
    {"prefer-d", `/\\[0-9]/v`, `/\\\d/v`},
    // The tree has no quantified lookahead, so the rules on it leave one alone.
    {"no-dupe-characters-character-class", `/(?=[aa])*/`, silent},
    {"no-dupe-characters-character-class", `/(?=[aa])/`, reported},
    {"no-zero-quantifier", `/\u{0}/u`, silent},
    {"no-zero-quantifier", `/\u{0}/`, reported},
    {"no-zero-quantifier", `/a{0,}/`, silent},
    {"no-zero-quantifier", `/a{0,0}/`, reported},
    {"no-useless-two-nums-quantifier", `/a{2,3}/`, silent},
    {"no-useless-two-nums-quantifier", `/a{2,2}?/`, `/a{2}?/`},
    {"prefer-plus-quantifier", `/a{1,x}/`, silent},
    {"prefer-plus-quantifier", `/a{1,99999999999999999999}/`, silent},
    {"prefer-plus-quantifier", `/a{1,/`, silent},
    {"prefer-star-quantifier", `/a{0,x}/`, silent},
    {"prefer-star-quantifier", `/é{0,}/`, `/é*/`},
    {"prefer-question-quantifier", `/a{,1}/`, silent},
    {"prefer-question-quantifier", `/a{0,1}?/`, `/a??/`},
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
