package linthost

import (
  "encoding/json"
  "slices"
  "testing"
)

// TestNoConfusingVoidExpressionAgreesWithUpstream verifies that
// `typescript/no-confusing-void-expression` finds each value of type `void` that
// a place takes, whatever expression gives it.
//
// The rule once read the `void` operator alone and asked no type, so
// `const a = log()` passed, and `const a = void run()` was reported for a call
// that gives a value.
//
//  1. Report the calls, templates and awaits of type `void` by their place.
//  2. Rewrite short arrow functions and returns, unless a value may be returned.
//  3. Set each option, and refuse one of another shape.
//
// @evidence contracts/testing.md#behavioral-verification The production cycle runs the rule over a checked Program with each option, and its findings, fixed texts and suggested texts are compared.
// @evidence contracts/testing.md#independent-expectations The test file of typescript-eslint 8.77.0 decides the rows. The types come from TypeScript's own library and from declarations in the row.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows differ in the declared or expected type, the place of the call, or one comment that decides the answer.
// @evidence contracts/testing.md#execution-ownership Every row checks one file of a project that exists in memory, in the lint Go process.
func TestNoConfusingVoidExpressionAgreesWithUpstream(t *testing.T) {
  const rule = "typescript/no-confusing-void-expression"
  const names = "declare const a: boolean, u: undefined; declare function b(...values: unknown[]): number; declare function v(...values: unknown[]): void; "
  const arrow, operator, returning = `{"ignoreArrowShorthand":true}`, `{"ignoreVoidOperator":true}`, `{"ignoreVoidReturningFunctions":true}`
  // Each row gives the reported texts and the source after the fixes, which is
  // empty when they change nothing.
  for _, row := range []struct {
    options, source string
    want            []string
    fixed           string
  }{
    {"", "() => b(); v(); a && v(1); a || v(1); a ?? v(1); a ? v(1) : v(2); console?.log(1); const c = b(), d = void b();", nil, ""},
    {"", "const c = v(1);", []string{"v(1)"}, ""},
    {"", "const c = console?.log(1);", []string{"console?.log(1)"}, ""},
    {"", "b(v(1)); [v(2)]; ({ c: v(3) }); void v(4); !v(5); v(6) as unknown;", []string{"v(1)", "v(2)", "v(3)", "v(4)", "v(5)", "v(6)"}, ""},
    {"", "v(1) ? 1 : 2; (v(2) && true) || false; (a && v(3)) || v(4);", []string{"v(1)", "v(2)", "v(3)"}, ""},
    {"", "function f() { return (v(1), a); } function g() { return (a, v(2), a); }", nil, ""},
    {"", "function f() { return (a, v(1)); } function g() { return ((a, v(2)), a); }", []string{"v(1)", "v(2)"}, ""},
    {"", "declare function tag(text: TemplateStringsArray): void; const c = tag`1`; tag`2`;", []string{"tag`1`"}, ""},
    {"", "declare const p: Promise<void>; async function f() { b(await p); await p; const c = p.then(b); }", []string{"await p"}, ""},
    {"", "function f<T extends void>(c: () => T) { b(c()); } function g<T>(c: () => T) { b(c()); }", []string{"c()"}, ""},

    {"", "() => v(1);", []string{"v(1)"}, "() => { v(1); };"},
    {"", "() => (v(1));", []string{"v(1)"}, "() => { v(1); };"},
    {"", "() => a && v(1);", []string{"v(1)"}, ""},
    {"", "() => u && v(1);", []string{"v(1)"}, "() => { u && v(1); };"},
    {"", "() => (a ? v(1) : v(2));", []string{"v(1)", "v(2)"}, "() => { a ? v(1) : v(2); };"},
    {"", "() => (a ? v(1) : a);", []string{"v(1)"}, ""},
    {"", "() => /* c */ v(1);", []string{"v(1)"}, ""},
    {"", "() => function () {}();", []string{"function () {}()"}, ""},
    {"", "const c = <T,>(): T => v(1);", []string{"v(1)"}, ""},
    {"", "const c = <T,>(): T | void => v(1);", []string{"v(1)"}, "const c = <T,>(): T | void => { v(1); };"},
    {"", "const c = <T extends undefined>(): T => v(1);", []string{"v(1)"}, ""},
    {"", "const c = async <T,>(): Promise<T> => v(1);", []string{"v(1)"}, ""},
    {"", "const c = async <T,>(): Promise<T | void> => v(1);", []string{"v(1)"}, "const c = async <T,>(): Promise<T | void> => { v(1); };"},

    {"", "function f() { return v(1); b(); }", []string{"v(1)"}, "function f() { v(1); return; b(); }"},
    {"", "function f() { return v(1); }", []string{"v(1)"}, "function f() { v(1); }"},
    {"", "class C { d() { return v(1); } }", []string{"v(1)"}, "class C { d() { v(1); } }"},
    {"", "function f() { if (a) return v(1); b(); }", []string{"v(1)"}, "function f() { if (a) { v(1); return; } b(); }"},
    {"", "function f() { if (a) { return v(1); } b(); }", []string{"v(1)"}, "function f() { if (a) { v(1); return; } b(); }"},
    {"", "function f() { switch (a) { case true: return v(1); } }", []string{"v(1)"}, "function f() { switch (a) { case true: { v(1); return; } } }"},
    {"", "function f() {\n  b()\n  return [1].forEach(b)\n}", []string{"[1].forEach(b)"}, "function f() {\n  b()\n  ;[1].forEach(b);\n}"},
    {"", "function f() {\n  b();\n  return [1].forEach(b);\n}", []string{"[1].forEach(b)"}, "function f() {\n  b();\n  [1].forEach(b);\n}"},
    {"", "function f() { return a ? v(1) : a; }", []string{"v(1)"}, ""},
    {"", "function f() { return u ? v(1) : u; }", []string{"v(1)"}, "function f() { u ? v(1) : u; }"},
    {"", "function f() { return /* c */ v(1); }", []string{"v(1)"}, ""},
    {"", "function f(): unknown { return v(1); }", []string{"v(1)"}, ""},
    {"", "function f(): any { return v(1); }", []string{"v(1)"}, "function f(): any { v(1); }"},

    {arrow, "() => v(1); () => a && v(1); () => (a ? v(1) : v(2));", nil, ""},
    {arrow, "() => void v(1);", []string{"v(1)"}, ""},

    {operator, "!void v(1); +void (a && v(1)); () => void ((a && void v(1)) || v(2)); const c = (a && void v(1)) || void v(2); function f() { return void v(1); }", nil, ""},
    {operator, "function f() { return v(1); }", []string{"v(1)"}, "function f() { return void v(1); }"},
    {operator, "() => a || v(1);", []string{"v(1)"}, "() => a || void v(1);"},

    {returning, "function f(): void { return v(1); } const c = (): void => v(1); const d = { e(): void { return v(1); } }; class C { d(): void { { return v(1); } } }", nil, ""},
    {returning, "type F = () => void; const c: F = () => v(1); const d = (() => v(1)) as F; const e: { f: F } = { f: () => v(1) }; class C { d: F = function () { return v(1); }; }", nil, ""},
    {returning, "declare function f(c: (() => void) | (() => string) | string): void; f(() => v(1)); type F = () => () => void; const c: F = () => () => v(1); function g(): void | string { return v(1); }", nil, ""},
    {returning, "function f() { return v(1); }", []string{"v(1)"}, "function f() { v(1); }"},
    {returning, "function f(): void { const c = () => { return v(1); }; }", []string{"v(1)"}, "function f(): void { const c = () => { v(1); }; }"},
    {returning, "const c: () => unknown = () => v(1);", []string{"v(1)"}, "const c: () => unknown = () => { v(1); };"},
    {returning, "const c = (): unknown => v(1);", []string{"v(1)"}, ""},
    {returning, "const c = async (): Promise<void> => v(1);", []string{"v(1)"}, "const c = async (): Promise<void> => { v(1); };"},
  } {
    source := names + row.source
    var options json.RawMessage
    if row.options != "" {
      options = json.RawMessage(row.options)
    }
    _, _, findings := runRuleFindingsSnapshot(t, rule, source, options)
    var got []string
    for _, finding := range findings {
      got = append(got, source[finding.Pos:finding.End])
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s with %q reports %q, want %q", row.source, row.options, got, row.want)
    }
    want := row.fixed
    if want == "" {
      want = row.source
    }
    if fixed, _ := applyFindingFixesToText(source, findings); fixed != names+want {
      t.Errorf("%s with %q becomes %q, want %q", row.source, row.options, fixed, names+want)
    }
  }

  for source, want := range map[string]string{
    "b(v(1));":         "b(void v(1));",
    "v(1) ? 1 : 2;":    "void v(1) ? 1 : 2;",
    "const c = v(1)!;": "const c = (void v(1))!;",
  } {
    source, want = names+source, names+want
    _, _, findings := runRuleFindingsSnapshot(t, rule, source, json.RawMessage(operator))
    if len(findings) != 1 || len(findings[0].Fix) != 0 || len(findings[0].Suggestions) != 1 {
      t.Errorf("%s: %+v, want one suggestion", source, findings)
    } else if got, _ := applyFindingFixesToText(source, []*Finding{{Fix: findings[0].Suggestions[0].Edits}}); got != want {
      t.Errorf("the suggestion gives %q, want %q", got, want)
    }
  }
  for _, options := range []string{`true`, `{"ignoreArrowShorthand":1}`, `{"ignoreVoidOperator":null}`, `{"ignoreVoid":true}`} {
    if _, err := newRuleSnapshotEngine(rule, json.RawMessage(options)); err == nil {
      t.Errorf("the options %s must be refused", options)
    }
  }
}
