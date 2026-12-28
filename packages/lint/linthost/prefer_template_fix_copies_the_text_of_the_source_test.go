package linthost

import "testing"

// TestPreferTemplateFixCopiesTheTextOfTheSource verifies the fix of
// prefer-template spells a string in the template as the source spelled it.
//
// The fix once wrote the value of the string. `"\u00a0"` then became a space
// nobody can see, and a long text broken by a backslash one long line. Copied
// text needs care of its own, since a template ends at a backtick, opens a
// placeholder at `${` and holds no octal escape.
//
//  1. Fix strings with escapes, continued lines, quotes, backticks, slashes and
//     `${`, also where the characters come from two operands or an empty string
//     stands between them.
//  2. Require a report alone where no template spells the string the same way.
//  3. Require a suggestion where a comment beside a string would be lost.
//
// @evidence contracts/testing.md#behavioral-verification The real fixer rewrites each source, and every complete output is compared.
// @evidence contracts/testing.md#independent-expectations The ECMAScript grammar of strings and templates decides each output, whose value equals that of the concatenation.
// @evidence contracts/testing.md#distinguishing-cases An escaped backslash before `$` stands beside an escaped `$`, and an escaped zero before a letter beside one before a digit. An escaped line break stands beside a raw one that two operands form, and `//` in a string beside a real comment.
// @evidence contracts/testing.md#execution-ownership The rule and the edit applier run on parsed text in the lint Go process.
func TestPreferTemplateFixCopiesTheTextOfTheSource(t *testing.T) {
  for _, pair := range [][2]string{
    {`f("\u00a0\x41" + a);`, "f(`\\u00a0\\x41${\"\" + (a)}`);"},
    {`f("\r\n" + a);`, "f(`\\r\\n${\"\" + (a)}`);"},
    {"f('b\\\nc' + a);", "f(`b\\\nc${\"\" + (a)}`);"},
    {`f('b\'c"d\"' + a);`, "f(`b'c\"d\\\"${\"\" + (a)}`);"},
    {"f('b`c\\`' + a);", "f(`b\\`c\\`${\"\" + (a)}`);"},
    {`f("${b}" + a);`, "f(`\\${b}${\"\" + (a)}`);"},
    {`f("\${b}" + a);`, "f(`\\${b}${\"\" + (a)}`);"},
    {`f("\\$" + "{" + a);`, "f(`\\\\\\${${\"\" + (a)}`);"},
    {`f("\$" + "{" + a);`, "f(`\\${${\"\" + (a)}`);"},
    {`f("$" + a);`, "f(`$${\"\" + (a)}`);"},
    {`f("$" + "" + a);`, "f(`$${\"\" + (a)}`);"},
    {`f("https://" + a);`, "f(`https://${\"\" + (a)}`);"},
    {`f("\0" + "b" + a);`, "f(`\\0b${\"\" + (a)}`);"},
    {"f(`b\\n` + a);", "f(`b\\n${\"\" + (a)}`);"},
  } {
    t.Run(pair[0], func(t *testing.T) { assertFixSnapshot(t, "prefer-template", pair[0], pair[1]) })
  }
  for _, source := range []string{
    `f("\1" + a);`,
    `f("\01" + a);`,
    `f("\8" + a);`,
    `f("\0" + "1" + a);`,
    "f('b\\\r' + `\nc` + a);",
  } {
    t.Run(source, func(t *testing.T) { assertReportOnlySnapshot(t, "prefer-template", source) })
  }
  assertSuggestionSnapshot(
    t,
    "prefer-template",
    `f(("b" /* c */) + a);`,
    "Use a template literal, discarding the comments between the operands.",
    "f(`b${\"\" + (a)}`);",
  )
}

// TestPreferTemplateReportsTheOutermostChainOnce verifies a concatenation has one
// finding, on the outermost chain that its operands belong to.
//
// The search for that chain once read the whole outer chain again at each step,
// so a generated text of many parts took quadratic time. It now reads only what
// a step adds, which must not change where the finding stands.
//
//  1. Nest a chain in the parentheses of another one, and require the outer one.
//  2. Nest it in a sum without a string, and require the inner one.
//  3. Build a chain of two thousand operands, and require one finding.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed source, and the text of every finding is compared.
// @evidence contracts/testing.md#independent-expectations One rewrite of the outermost chain covers the chains inside it, while a sum of numbers is no concatenation.
// @evidence contracts/testing.md#distinguishing-cases A string stands left and right of the inner chain, and the sums around it hold none.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestPreferTemplateReportsTheOutermostChainOnce(t *testing.T) {
  assertRuleFindingRanges(t, "prefer-template", `f('a' + (b + 'c'));`, `'a' + (b + 'c')`)
  assertRuleFindingRanges(t, "prefer-template", `f((b + 'c') + d + ('e'));`, `(b + 'c') + d + ('e')`)
  assertRuleFindingRanges(t, "prefer-template", `f(d + ((b + 'c') + e));`, `b + 'c'`)
  assertRuleFindingRanges(t, "prefer-template", `f(d * (b + 'c'));`, `b + 'c'`)

  chain := "'a'"
  for range 1000 {
    chain += " + b + 'c'"
  }
  assertRuleFindingRanges(t, "prefer-template", "f("+chain+");", chain)
}
