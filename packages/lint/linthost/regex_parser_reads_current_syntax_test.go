package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRegexParserReadsCurrentSyntax verifies the rules see a pattern that uses
// modifiers, repeats a group name or escapes a character a `v`-mode class
// reserves (#3641).
//
// The parser refused all three, and a rule reports nothing for a pattern that
// does not parse.
//
//  1. Run rules on valid patterns whose problem stands beside the newer syntax.
//  2. Require that better-regex leaves patterns with modifiers alone, also where
//     a modifier turns off the flag that a shorthand needs.
//  3. Parse valid patterns and print them back. Refuse their invalid neighbors.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs registered rules on parsed literals and the parser answers for each pattern alone.
// @evidence contracts/testing.md#independent-expectations ECMAScript allows a repeated name only in alternatives of one disjunction, each of the modifiers i, m and s once, and the escape of a reserved character only in a class under v.
// @evidence contracts/testing.md#distinguishing-cases Every accepted form has a refused neighbor. Names repeat across alternatives, after a disjunction and in a nested group.
// @evidence contracts/testing.md#execution-ownership Every row parses one line of text in the lint Go process without a Program.
func TestRegexParserReadsCurrentSyntax(t *testing.T) {
  for _, row := range []struct {
    rule, expression string
    want             int
  }{
    {"regexp/no-empty-capturing-group", `/(?i:a)()/`, 1},
    {"regexp/no-empty-capturing-group", `/(?<a>x)|(?<a>y)()/`, 1},
    {"regexp/no-empty-capturing-group", `/[\&]()/v`, 1},
    {"regexp/no-empty-capturing-group", `/(?i:a)(?<a>x)/`, 0},
    {"regexp/no-empty-group", `/(?-s:)a/`, 1},
    {"regexp/no-useless-flag", `/(?i:5)/m`, 1},
    {"regexp/no-useless-flag", `/(?-i:a)b/i`, 0},
    {"unicorn/better-regex", `/(?i:[0-9])/`, 0},
    {"unicorn/better-regex", `/(?<a>[0-9])|(?<a>x)/`, 1},
    {"unicorn/better-regex", `new RegExp("(?-i:[a-z0-9_])", "i")`, 0},
    {"unicorn/better-regex", `new RegExp("(?:[a-z0-9_])", "i")`, 1},
  } {
    source := "const value = " + row.expression + ";\n"
    findings := NewEngine(RuleConfig{row.rule: SeverityError}).Run([]*shimast.SourceFile{parseTS(t, source)}, nil)
    if len(findings) != row.want {
      t.Errorf("%s has %d findings for %s, want %d", row.rule, len(findings), row.expression, row.want)
    }
  }

  for _, row := range []struct {
    pattern, flags string
    valid          bool
  }{
    {`(?i:a)`, "", true},
    {`(?ims:a)`, "", true},
    {`(?i-ms:a)`, "u", true},
    {`(?-i:a)`, "i", true},
    {`(?i-:a)`, "", true},
    {`(?-:a)`, "", false},
    {`(?ii:a)`, "", false},
    {`(?i-i:a)`, "", false},
    {`(?g:a)`, "", false},
    {`(?i`, "", false},
    {`(?i)a`, "", false},

    {`(?<a>x)|(?<a>y)`, "", true},
    {`(?:(?<a>x)|(?<a>y)|z)\k<a>`, "", true},
    {`(?<b>w)(?:(?<a>x)|(?<a>y))`, "", true},
    {`(?<a>x)(?<a>y)`, "", false},
    {`(?<a>(?<a>x))`, "", false},
    {`(?:(?<a>x)|y)(?<a>z)`, "", false},
    {`(?:y|(?<a>x))(?<a>z)`, "", false},
    {`(?<a>x)(?:y|(?<a>z))`, "", false},

    {"[\\&\\-\\!\\#\\%\\,\\:\\;\\<\\=\\>\\@\\`\\~]", "v", true},
    {`[\&]`, "u", false},
    {`\&`, "v", false},
    {`[\e]`, "v", false},
    {`\&`, "", true},
  } {
    tree, err := regexParsePattern(row.pattern, row.flags, true)
    if (err == nil) != row.valid {
      t.Errorf("/%s/%s: error %v, want valid=%t", row.pattern, row.flags, err, row.valid)
      continue
    }
    if row.valid && regexGeneratePattern(tree.Body) != row.pattern {
      t.Errorf("/%s/%s prints as /%s/", row.pattern, row.flags, regexGeneratePattern(tree.Body))
    }
  }
}
