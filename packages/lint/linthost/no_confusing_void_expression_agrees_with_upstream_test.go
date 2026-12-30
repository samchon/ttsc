package linthost

import (
  "slices"
  "strings"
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
//  2. Require the advice that fits a short arrow function, the last `return`, an
//     earlier one, and any other place.
//
// @evidence contracts/testing.md#behavioral-verification The production cycle runs the rule over a checked Program, and its reported texts and messages are compared.
// @evidence contracts/testing.md#independent-expectations The test file of typescript-eslint 8.77.0 decides the rows. The types come from TypeScript's own library and from declarations in the row.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows differ in the type of the call or in its place, and each place has an advice of its own.
// @evidence contracts/testing.md#execution-ownership Every row checks one file of a project that exists in memory, in the lint Go process.
func TestNoConfusingVoidExpressionAgreesWithUpstream(t *testing.T) {
  const rule = "typescript/no-confusing-void-expression"
  const names = "declare const a: boolean, u: undefined; declare function b(...values: unknown[]): number; declare function v(...values: unknown[]): void; "
  // Each place is a part of its message.
  const inside, arrow, last, earlier = "Move it to its own statement", "add braces to the arrow function", "remove the `return` statement", "move it before the `return` statement"
  for _, row := range []struct {
    source, place string
    want          []string
  }{
    {"() => b(); v(); a && v(1); a || v(1); a ?? v(1); a ? v(1) : v(2); console?.log(1); const c = b(), d = void b();", "", nil},
    {"function f() { return (v(1), a); } function g() { return (a, v(2), a); }", "", nil},

    {"const c = v(1);", inside, []string{"v(1)"}},
    {"const c = console?.log(1);", inside, []string{"console?.log(1)"}},
    {"b(v(1)); [v(2)]; ({ c: v(3) }); void v(4); !v(5); v(6) as unknown;", inside, []string{"v(1)", "v(2)", "v(3)", "v(4)", "v(5)", "v(6)"}},
    {"v(1) ? 1 : 2; (v(2) && true) || false; (a && v(3)) || v(4);", inside, []string{"v(1)", "v(2)", "v(3)"}},
    {"function f() { return (a, v(1)); } function g() { return ((a, v(2)), a); }", inside, []string{"v(1)", "v(2)"}},
    {"declare function tag(text: TemplateStringsArray): void; const c = tag`1`; tag`2`;", inside, []string{"tag`1`"}},
    {"declare const p: Promise<void>; async function f() { b(await p); await p; const c = p.then(b); }", inside, []string{"await p"}},
    {"function f<T extends void>(c: () => T) { b(c()); } function g<T>(c: () => T) { b(c()); }", inside, []string{"c()"}},

    {"() => v(1);", arrow, []string{"v(1)"}},
    {"() => (v(1));", arrow, []string{"v(1)"}},
    {"() => u && v(1);", arrow, []string{"v(1)"}},
    {"() => (a ? v(1) : v(2));", arrow, []string{"v(1)", "v(2)"}},
    {"const c = <T,>(): T => v(1);", arrow, []string{"v(1)"}},

    {"function f() { return v(1); }", last, []string{"v(1)"}},
    {"class C { d() { return v(1); } }", last, []string{"v(1)"}},
    {"function f() { return a ? v(1) : a; }", last, []string{"v(1)"}},
    {"function f(): unknown { return v(1); }", last, []string{"v(1)"}},

    {"function f() { return v(1); b(); }", earlier, []string{"v(1)"}},
    {"function f() { if (a) return v(1); b(); }", earlier, []string{"v(1)"}},
    {"function f() { if (a) { return v(1); } b(); }", earlier, []string{"v(1)"}},
    {"function f() { switch (a) { case true: return v(1); } }", earlier, []string{"v(1)"}},
  } {
    source := names + row.source
    _, _, findings := runRuleFindingsSnapshot(t, rule, source, nil)
    var got []string
    for _, finding := range findings {
      got = append(got, source[finding.Pos:finding.End])
      if !strings.Contains(finding.Message, row.place) {
        t.Errorf("%s has the message %q, want %q in it", row.source, finding.Message, row.place)
      }
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s reports %q, want %q", row.source, got, row.want)
    }
  }
}
