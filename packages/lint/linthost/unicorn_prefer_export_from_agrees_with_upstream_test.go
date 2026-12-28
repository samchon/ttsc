package linthost

import (
  "encoding/json"
  "testing"
)

// TestUnicornPreferExportFromAgreesWithUpstream verifies that
// `unicorn/prefer-export-from` finds every export of an imported name, and
// moves each into an `export … from`.
//
// The rule once reported a statement `export { a }` with an unrenamed name of a
// named import. Default, renamed and namespace exports and `export const`
// passed, and neither the option nor a fix existed.
//
// The fix also once deleted an import in use when another declaration of its name
// stood nearer: a value beside a use as a type, or a parameter beside a use in a
// decorator or a computed name.
//
//  1. Apply the fixes until nothing changes, for each form, each import around
//     it and each inner declaration of its name.
//  2. Withhold them where a comment would be lost.
//  3. Pass exports without a counterpart and names with a second declaration.
//  4. Set the option, and refuse one of another shape.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript with each option, and its findings, settled texts and suggested texts are compared.
// @evidence contracts/testing.md#independent-expectations The test file of eslint-plugin-unicorn 64.0.0 decides the rows, the scoping rules of TypeScript decide which use keeps an import, and every settled module exports the names of the first one by ECMAScript.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows differ in one use, comment, attribute, `type` or existing export that decides what is written and whether the import stays.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornPreferExportFromAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/prefer-export-from"
  for _, row := range [][2]string{
    {"import a from 'e';\nexport default a;\n", "export { default } from 'e';\n"},
    {"import a from 'e';\nexport { a as b };\n", "export { default as b } from 'e';\n"},
    {"import a from 'e';\nexport const b = a;\n", "export { default as b } from 'e';\n"},
    {"import { a } from 'e';\r\nexport default a;", "export { a as default } from 'e';"},
    {"import { a as b } from 'e'\nexport { b }\n", "export { a as b } from 'e'\n"},
    {"import * as a from 'e';\nexport { a as b };\n", "export * as b from 'e';\n"},
    {"import { 'a b' as c } from 'e';\nexport { c as 'a b' };\n", "export { 'a b' } from 'e';\n"},
    // The other names of the import stay, and so does one with another use.
    {"import { a, b } from 'e';\nexport { a };\n", "import { b } from 'e';\nexport { a } from 'e';\n"},
    {"import { a, b } from 'e';\nexport { b };\n", "import { a } from 'e';\nexport { b } from 'e';\n"},
    {"import a, { b } from 'e';\nexport { a };\n", "import { b } from 'e';\nexport { default as a } from 'e';\n"},
    {"import a, { b } from 'e';\nexport { b };\n", "import a from 'e';\nexport { b } from 'e';\n"},
    {"import a, * as b from 'e';\nexport { a };\n", "import * as b from 'e';\nexport { default as a } from 'e';\n"},
    {"import a from 'e';\na.b = 1;\nexport { a };\n", "import a from 'e';\na.b = 1;\nexport { default as a } from 'e';\n"},
    {"import a from 'e';\nlet b: typeof a;\nexport { a };\n", "import a from 'e';\nlet b: typeof a;\nexport { default as a } from 'e';\n"},
    {"import a from 'e';\n{ const a = 1; b(a); }\nexport { a };\n", "{ const a = 1; b(a); }\nexport { default as a } from 'e';\n"},
    // The path of an `import()` type starts at its module, not at the import.
    {"import { a } from 'e';\ntype b = import('f').a;\nexport { a };\n", "type b = import('f').a;\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\ntype b = import('f').a.c;\nexport { a };\n", "type b = import('f').a.c;\nexport { a } from 'e';\n"},
    // Several exports settle in one statement.
    {"import a, { b, c } from 'e';\nexport { a, b as d };\nexport default c;\n", "export { c as default, b as d, default as a } from 'e';\n"},
    {"import a from 'e';\nexport default a;\nexport { a };\n", "export { default, default as a } from 'e';\n"},
    // One of the same module and attributes takes the name.
    {"import a from 'e';\nexport { a };\nexport { b, } from 'e';\n", "export { b, default as a, } from 'e';\n"},
    {"import a from 'e';\nexport { a };\nexport {} from 'e';\n", "export { default as a } from 'e';\n"},
    {"import a from 'e';\nexport { a };\nexport * from 'e';\n", "export { default as a } from 'e';\nexport * from 'e';\n"},
    {"import * as a from 'e';\nexport { a };\nexport { b } from 'e';\n", "export * as a from 'e';\nexport { b } from 'e';\n"},
    {"import a from 'e';\nexport { a };\nexport { b } from './e';\n", "export { default as a } from 'e';\nexport { b } from './e';\n"},
    {"import a from 'e' with { type: 'json' };\nexport default a;\nexport { b } from 'e';\n", "export { default } from 'e' with { type: 'json' };\nexport { b } from 'e';\n"},
    {"import a from 'e' with { type: 'json' };\nexport { a };\nexport { b } from 'e' with { type: 'json' };\n", "export { b, default as a } from 'e' with { type: 'json' };\n"},
    // A type stays a type, and values that were loaded for it stay loaded.
    {"import type { a } from 'e';\nexport { a };\n", "export { type a } from 'e';\n"},
    {"import type a from 'e';\nexport { a };\n", "export { type default as a } from 'e';\n"},
    {"import type * as a from 'e';\nexport { a };\n", "export type * as a from 'e';\n"},
    {"import type { a } from 'e';\n{ const a = 1; b(a); }\nexport { a };\n", "{ const a = 1; b(a); }\nexport { type a } from 'e';\n"},
    {"import type { a } from 'e';\nlet b: a;\nexport { a };\n", "import type { a } from 'e';\nlet b: a;\nexport { type a } from 'e';\n"},
    // An inner declaration takes the uses that ask for what it is: a value, a
    // type or a namespace. Any other use keeps the import.
    {"import type { a } from 'e';\n{ const a = 1; let b: a; }\nexport { a };\n", "import type { a } from 'e';\n{ const a = 1; let b: a; }\nexport { type a } from 'e';\n"},
    {"import { a } from 'e';\n{ const a = 1; let b: a; }\nexport { a };\n", "import { a } from 'e';\n{ const a = 1; let b: a; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n{ const a = 1; let b: typeof a; }\nexport { a };\n", "{ const a = 1; let b: typeof a; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n{ const a = 1; let b: a.c; }\nexport { a };\n", "import { a } from 'e';\n{ const a = 1; let b: a.c; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n{ const a = 1; let b: typeof a.c; }\nexport { a };\n", "{ const a = 1; let b: typeof a.c; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n{ const a = 1; interface b extends a {} }\nexport { a };\n", "import { a } from 'e';\n{ const a = 1; interface b extends a {} }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n{ const a = 1; class b extends a {} }\nexport { a };\n", "{ const a = 1; class b extends a {} }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n{ type a = 1; let b: a; }\nexport { a };\n", "{ type a = 1; let b: a; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n{ type a = 1; let b: typeof a; }\nexport { a };\n", "import { a } from 'e';\n{ type a = 1; let b: typeof a; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n{ interface a {} let b: a; }\nexport { a };\n", "{ interface a {} let b: a; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n{ class a {} let b: a = new a(); }\nexport { a };\n", "{ class a {} let b: a = new a(); }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n{ class a {} let b: a.c; }\nexport { a };\n", "import { a } from 'e';\n{ class a {} let b: a.c; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n{ enum a { c } let b: a, d: a.c = a.c; }\nexport { a };\n", "{ enum a { c } let b: a, d: a.c = a.c; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\nfunction b<a>(c: a): a;\nfunction b<a>(c: a): a { return c; }\nexport { a };\n", "function b<a>(c: a): a;\nfunction b<a>(c: a): a { return c; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\nclass b<a> { c: a; }\ntype d = { [a in e]: a } | (<a>() => a);\nexport { a };\n", "class b<a> { c: a; }\ntype d = { [a in e]: a } | (<a>() => a);\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\ntype b<c> = c extends infer a ? a : 1;\nexport { a };\n", "type b<c> = c extends infer a ? a : 1;\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\ntype b<c> = c extends infer a ? 1 : a;\nexport { a };\n", "import { a } from 'e';\ntype b<c> = c extends infer a ? 1 : a;\nexport { a } from 'e';\n"},
    // The names in the body of a function are unknown to its parameters.
    {"import { a } from 'e';\nfunction b(c: a) { type a = 1; }\nexport { a };\n", "import { a } from 'e';\nfunction b(c: a) { type a = 1; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\nfunction b(c = a) { const a = 1; }\nexport { a };\n", "import { a } from 'e';\nfunction b(c = a) { const a = 1; }\nexport { a } from 'e';\n"},
    // A decorator and a computed name run before the function around them.
    {"import { a } from 'e';\nclass b { [a](a) {} }\nexport { a };\n", "import { a } from 'e';\nclass b { [a](a) {} }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\nclass b { [(() => a)()](a) {} }\nexport { a };\n", "import { a } from 'e';\nclass b { [(() => a)()](a) {} }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\nclass b { c(@a a) {} }\nexport { a };\n", "import { a } from 'e';\nclass b { c(@a a) {} }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\nclass b { @a c(a) {} }\nexport { a };\n", "import { a } from 'e';\nclass b { @a c(a) {} }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\n@b(1 as a) class c<a> {}\nexport { a };\n", "import { a } from 'e';\n@b(1 as a) class c<a> {}\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\nclass b { c(a, d = a) {} }\nexport { a };\n", "class b { c(a, d = a) {} }\nexport { a } from 'e';\n"},
    // An alias asks for a namespace, one of types alone is no value, and what an
    // alias stands for is unknown here.
    {"import { a } from 'e';\nnamespace b { const a = 1; export import c = a; }\nexport { a };\n", "import { a } from 'e';\nnamespace b { const a = 1; export import c = a; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\nnamespace b { namespace a { export const c = 1; } export import d = a; }\nexport { a };\n", "namespace b { namespace a { export const c = 1; } export import d = a; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\nnamespace b { namespace a { export type c = 1; } export const d = a; }\nexport { a };\n", "import { a } from 'e';\nnamespace b { namespace a { export type c = 1; } export const d = a; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\nnamespace b { namespace a { export const c = 1; } export const d = a; }\nexport { a };\n", "namespace b { namespace a { export const c = 1; } export const d = a; }\nexport { a } from 'e';\n"},
    {"import { a } from 'e';\nnamespace b { import a = c.d; let f: a; }\nexport { a };\n", "import { a } from 'e';\nnamespace b { import a = c.d; let f: a; }\nexport { a } from 'e';\n"},
    {"import { type a } from 'e';\nexport { a as b };\nexport { c } from 'e';\nexport type { d } from 'e';\n", "export { c } from 'e';\nexport type { d, a as b } from 'e';\n"},
    {"import { a } from 'e';\nexport { a };\nexport type { b } from 'e';\n", "export { a } from 'e';\nexport type { b } from 'e';\n"},
    {"import { a } from 'e';\nexport type { a };\n", "import { a } from 'e';\nexport { type a } from 'e';\n"},
    {"import * as a from 'e';\nexport { type a };\n", "import * as a from 'e';\nexport type * as a from 'e';\n"},
  } {
    got, settled := row[0], false
    // Fixes that meet wait for the next run, so only a run without a finding is
    // the last.
    for range maxFixPasses {
      _, _, findings := runRuleFindingsSnapshot(t, rule, got, nil)
      if len(findings) == 0 {
        settled = true
        break
      }
      got, _ = applySnapshotFixes(got, findings)
    }
    if !settled {
      t.Errorf("%q still has findings after %d runs: %q", row[0], maxFixPasses, got)
    } else if got != row[1] {
      t.Errorf("%q settles as %q, want %q", row[0], got, row[1])
    }
  }
  for _, source := range []string{
    "import /* b */ { a } from 'e'; export { a };",
    "import { a, /* b */ c } from 'e'; export { a };",
    "import { a } from 'e'; export { /* b */ a };",
    "import { a } from 'e'; export { a /* b */, c };",
    // The parser misses a semicolon here.
    "import { a } from 'e' export { a };",
  } {
    assertReportOnlySnapshot(t, rule, source)
  }

  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {rule, "import a, { b } from 'c'; d(a); export { a, b }; export default (a);", []string{"a", "b", "export default (a);"}},
    {rule, "import 'a'; import {} from 'a'; import * as b from 'a'; import c from 'a'; import { d } from 'a';", nil},
    {rule, "export * from 'a'; export { default } from 'a'; const b = import('a'); export { b };", nil},
    {rule, "import a from 'b'; export let c = a; export var d = a; export const { e } = { e: a }; export const f: g = a; export const h = a, i = a;", nil},
    {rule, "import a from 'b'; export const c = a; d(c);", nil},
    {rule, "import a from 'b'; const c = a; export { c }; namespace d { export const e = a; } a: for (;;) break a;", nil},
    {rule, "import a from 'b'; export = a;", nil},
    {rule, "import * as a from 'b'; export default a;", nil},
    {rule, "import * as a from 'b'; export { a as default };", nil},
    {rule, "import defer * as a from 'b'; export { a };", nil},
    {rule, "import A from 'a'; import A from 'a'; export { A };", nil},
    {rule, "type A = b; import A from 'a'; export { A };", nil},
  })

  const ignoreUsed = `{"ignoreUsedVariables":true}`
  for _, source := range []string{
    "import a from 'c'; d(a); export { a };",
    "import a, { b } from 'c'; d(a); export { b };",
    "import * as a from 'c'; export default a; export { a as b };",
  } {
    assertRuleSkipsSourceWithOptions(t, rule, source, ignoreUsed)
  }
  assertFixSnapshotWithOptions(t, rule, "import { a } from 'c';\nexport default a;\n", ignoreUsed, "export { a as default } from 'c';\n")
  source := "import { a, b } from 'c';\nexport { b };\n"
  _, _, findings := runRuleFindingsSnapshot(t, rule, source, json.RawMessage(ignoreUsed))
  if len(findings) != 1 || len(findings[0].Fix) != 0 || len(findings[0].Suggestions) != 1 {
    t.Fatalf("beside a name without a use: %+v, want one suggestion", findings)
  }
  if got, _ := applyFindingFixesToText(source, []*Finding{{Fix: findings[0].Suggestions[0].Edits}}); got != "import { a } from 'c';\nexport { b } from 'c';\n" {
    t.Errorf("beside a name without a use the suggestion gives %q", got)
  }
  for _, options := range []string{`true`, `{"ignoreUsedVariables":1}`, `{"ignoreUsedVariables":null}`, `{"checkUsedVariables":true}`} {
    if _, err := newRuleSnapshotEngine(rule, json.RawMessage(options)); err == nil {
      t.Errorf("the options %s must be refused", options)
    }
  }
}
