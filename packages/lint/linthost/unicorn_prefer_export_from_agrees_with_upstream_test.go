package linthost

import "testing"

// TestUnicornPreferExportFromAgreesWithUpstream verifies that
// `unicorn/prefer-export-from` finds every export of an imported name.
//
// The rule once reported a statement `export { a }` with an unrenamed name of a
// named import. Default, renamed and namespace exports and `export const` passed.
//
//  1. Report each form of an export, beside other names, comments and types.
//  2. Pass exports without a counterpart and names with a second declaration.
//  3. Pass `export const c = a` where the file reads `c`, and report it where an
//     inner declaration of that name takes the read.
//  4. Compare the message, which writes the exported name as the source does.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript, and its reported texts and messages are compared.
// @evidence contracts/testing.md#independent-expectations The test file of eslint-plugin-unicorn 64.0.0 decides the rows, and the scoping rules of TypeScript decide which declaration a read stands for.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows differ in one use, modifier, declaration or place that decides the answer.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornPreferExportFromAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/prefer-export-from"
  rows := []unicornRuleRow{
    {rule, "import a from 'e'; export { a as b };", []string{"a as b"}},
    {rule, "import * as a from 'e'; export { a as b };", []string{"a as b"}},
    {rule, "import a, { b, c } from 'e'; export { a, b as d }; export default c;", []string{"a", "b as d", "export default c;"}},
    {rule, "import a, { b } from 'c'; d(a); export { a, b }; export default (a);", []string{"a", "b", "export default (a);"}},
    {rule, "import type { a } from 'e'; import * as b from 'e'; export { a }; export { type b };", []string{"a", "type b"}},
    {rule, "import /* b */ { a } from 'e'; export { /* b */ a /* b */, c };", []string{"a"}},
    // The parser misses a semicolon here.
    {rule, "import { a } from 'e' export { a };", []string{"a"}},

    {rule, "import 'a'; import {} from 'a'; import * as b from 'a'; import c from 'a'; import { d } from 'a';", nil},
    {rule, "export * from 'a'; export { default } from 'a'; const b = import('a'); export { b };", nil},
    {rule, "import a from 'b'; export let c = a; export var d = a; export const { e } = { e: a }; export const f: g = a; export const h = a, i = a;", nil},
    {rule, "import a from 'b'; const c = a; export { c }; namespace d { export const e = a; } a: for (;;) break a;", nil},
    {rule, "import a from 'b'; export = a;", nil},
    {rule, "import * as a from 'b'; export default a;", nil},
    {rule, "import * as a from 'b'; export { a as default };", nil},
    {rule, "import defer * as a from 'b'; export { a };", nil},
    {rule, "import A from 'a'; import A from 'a'; export { A };", nil},
    {rule, "type A = b; import A from 'a'; export { A };", nil},
  }
  const exported = "export const c = a;"
  for _, source := range []string{
    "d(c);",
    "typeof c;",
    "d({ c });",
    "{ type c = 1; let d: typeof c; }",
    "namespace d { namespace c { export type e = 1; } export const f = c; }",
    "let d: typeof c.e;",
    "function d<c>() { e(c); }",
    // What an alias of a member stands for is unknown here.
    "namespace d { import c = x.y; e(c); }",
    // The names in the body of a function are unknown to its parameters, and a
    // decorator and a computed name run before the function around them.
    "function d(e = c) { const c = 1; }",
    "class d { [c](c) {} }",
    "class d { e(@c c) {} }",
    "class d { @c e(c) {} }",
  } {
    rows = append(rows, unicornRuleRow{rule, "import a from 'b'; " + exported + " " + source, nil})
  }
  for _, source := range []string{
    "",
    "d({ c: 1 });",
    // An inner declaration takes the reads that ask for what it is.
    "{ const c = 1; d(c); }",
    "{ const c = 1; let d: typeof c; }",
    "{ type c = 1; let d: c; }",
    "{ class c {} let d: c = new c(); }",
    "{ enum c { e } d(c.e); }",
    "{ namespace c { export type e = 1; } let d: c.e; }",
    "namespace d { namespace c { export const e = 1; } export const f = c; }",
    "class d { e(c, f = c) {} }",
  } {
    rows = append(rows, unicornRuleRow{rule, "import a from 'b'; " + exported + " " + source, []string{exported}})
  }
  assertUnicornRuleRows(t, "main.ts", rows)

  for _, row := range [][2]string{
    {"import a from 'e'; export default a;", "Use `export…from` to re-export `default`."},
    {"import a from 'e'; export const b = a;", "Use `export…from` to re-export `b`."},
    {"import { 'a b' as c } from 'e'; export { c as 'a b' };", "Use `export…from` to re-export `'a b'`."},
  } {
    if _, _, findings := runRuleFindingsSnapshot(t, rule, row[0], nil); len(findings) != 1 || findings[0].Message != row[1] {
      t.Errorf("%s gives %+v, want the message %q", row[0], findings, row[1])
    }
  }
}
