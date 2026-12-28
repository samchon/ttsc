package linthost

import "testing"

// TestUnicornPreferStringReplaceAllAgreesWithUpstream verifies that
// `unicorn/prefer-string-replace-all` reads every call that replaces by a global
// expression, and writes a string only where it finds the same text.
//
// The rule once reported only a literal of plain characters. `/a/gi`, `/\\d+/g`
// and a pattern in a variable passed, `replaceAll(/a/g, …)` did as well, and no
// call was fixed.
//
//  1. Rewrite calls with each kind of pattern and each escape.
//  2. Pass the calls with another method, argument count, form or flag.
//  3. Name a short string in the message, and only a string for a long one.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript, and its findings, messages and fixed texts are compared.
// @evidence contracts/testing.md#independent-expectations The test file of eslint-plugin-unicorn 64.0.0 decides the rows, and each escape is a character of ECMAScript by its number.
// @evidence contracts/testing.md#distinguishing-cases Patterns beside each other differ in one escape, flag or quantifier that decides whether a string can say them.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornPreferStringReplaceAllAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/prefer-string-replace-all"
  for _, row := range [][2]string{
    // The method alone.
    {`/a/gi`, `/a/gi`},
    {`/a/gui`, `/a/gui`},
    {`/a/gm`, `/a/gm`},
    {`/[a]/g`, `/[a]/g`},
    {`/a?/g`, `/a?/g`},
    {`/a|b/g`, `/a|b/g`},
    {`/^a/g`, `/^a/g`},
    {`/\W/g`, `/\W/g`},
    {`/./g`, `/./g`},
    {`/\u{61}/g`, `/\u{61}/g`},
    {`/(?:)/g`, `/(?:)/g`},
    {`/\c/g`, `/\c/g`},
    {`/(?!a)+/g`, `/(?!a)+/g`},
    {`new RegExp("a", "g")`, `new RegExp("a", "g")`},
    {`RegExp(/a/g)`, `RegExp(/a/g)`},
    // A string that finds the same text.
    {`/a/g`, `'a'`},
    {`(/a/ug)`, `('a')`},
    {`/"'/g`, `'"\''`},
    {`/\./g`, `'.'`},
    {`/\\\./g`, `'\\.'`},
    {`/a\/b]/g`, `'a/b]'`},
    {`/\u200B\x20/g`, `'\u200B\x20'`},
    {`/\u{1f600}/gv`, `'\u{1f600}'`},
    {`/\uD83D\ude00/g`, `'\uD83D\ude00'`},
    {`/\n\v/g`, `'\n\v'`},
    {`/\cM\cj\cI\cA/g`, `'\r\n\t\u{1}'`},
    {`/\1\0\8/g`, `'\u{1}\u{0}8'`},
  } {
    assertFixSnapshot(t, rule, "a.replace("+row[0]+", b);", "a.replaceAll("+row[1]+", b);")
  }
  assertFixSnapshot(t, rule, "(a?.b/* c */.replace/* d */)(/* e */ /a/g /* f */, g);", "(a?.b/* c */.replaceAll/* d */)(/* e */ 'a' /* f */, g);")
  assertFixSnapshot(t, rule, "a.replaceAll(/\\r\\n/gu, b);", "a.replaceAll('\\r\\n', b);")

  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {rule, "a.replace(/a/, b); a.replaceAll(/a/, b); a.replace('a', b); a.replaceAll('a', b); a.replace(c, b); a.replaceAll(/a/gi, b); a.replaceAll(new RegExp('a', 'g'), b);", nil},
    {rule, "a.replace(/ag, b);", nil},
    {rule, "a.replace(/a/g); a.replace(/a/g, b, c); a.replace(/a/g, ...b); a.replace(...b, c); new a.replace(/a/g, b); replace(/a/g, b); a.replace?.(/a/g, b); a[replace](/a/g, b); a['replace'](/a/g, b); a.replaced(/a/g, b);", nil},
    {rule, "const c = new RegExp('a', 'g'); a.replace(c, b); const d = /a/gi; a.replace(d, b); const e = d; a.replace(e, b); function f() { a.replace(g, b); } const g = /a/g;", []string{"replace", "replace", "replace", "replace"}},
    {rule, "const c = new RegExp('a', d); a.replace(c, b); let e = /a/g; a.replace(e, b); a.replace(new B('a', 'g'), b); const f = g, g = f; a.replace(f, b); a.replace(new RegExp(), b); a.replace(new RegExp(...b), b); { const RegExp = b; a.replace(new RegExp('a', 'g'), b); }", nil},
    {rule, "a.replaceAll(/a/g, b);", []string{"/a/g"}},
  })
  for source, want := range map[string]string{
    "a.replace(/a/g, b);":                     "Prefer `String#replaceAll()` over `String#replace()`.",
    "a.replaceAll(/12345678901234567/g, b);":  "This pattern can be replaced with '12345678901234567'.",
    "a.replaceAll(/123456789012345678/g, b);": "This pattern can be replaced with a string literal.",
  } {
    if _, _, findings := runRuleFindingsSnapshot(t, rule, source, nil); len(findings) != 1 || findings[0].Message != want {
      t.Errorf("%s gives %+v, want the message %q", source, findings, want)
    }
  }
}
