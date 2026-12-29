package linthost

import (
  "encoding/json"
  "testing"
)

// TestFixSpliceKeepsNeighboringTokensApart verifies a fix changes only the
// tokens and the comments it names.
//
// Source without optional spaces is where a replacement meets the next word:
// `return!!x` became `returnx` (#2372). The same rewrites dropped a comment
// that stood between the tokens they replaced (#2373).
//
//  1. Splice texts between words, signs, slashes and punctuation.
//  2. Run each rule whose replacement can begin or end with a word over source
//     that leaves no space for it, beside the spaced form that needs none.
//  3. Put a redundant cast at the start of a statement, an arrow body and a
//     default export, where its operand would read as something else, and a
//     concatenation after an unterminated line, which a template would tag.
//     Remove an `await` there, and one that a line break parts from its operand.
//  4. Put a comment inside each replaced range, and beside it, and a string that
//     looks like one.
//
// @evidence contracts/testing.md#behavioral-verification Each rule runs through the engine, and the fix or the suggestion is applied to the source and compared whole.
// @evidence contracts/testing.md#independent-expectations ECMAScript's tokenization and automatic semicolon insertion decide where a space or a report without a fix is needed.
// @evidence contracts/testing.md#distinguishing-cases Each unsafe source has a neighbor that keeps the plain edit, so neither a blanket space nor a blanket refusal passes.
// @evidence contracts/testing.md#execution-ownership Sources stay in memory. Only the rules that resolve a global or a type load a Program.
func TestFixSpliceKeepsNeighboringTokensApart(t *testing.T) {
  for _, tc := range []struct{ before, after, text, want string }{
    {"return", "?1:2", "x", " x"},
    {"return ", " ?1:2", "x", "x"},
    {"(", "in b", "x", "x "},
    {"as", "in b", "const", " const "},
    {"é", "é", "x", " x "},
    {"a", `\u0062`, "x", " x "},
    {"a-", "-b", "-x-", " -x- "},
    {"a+", "", "-x", "-x"},
    {"a/", "", "/x/", " /x/"},
    {"import a", `from"m"`, "", " "},
    {"import a ", `from"m"`, "", ""},
    {"", "", "x", "x"},
  } {
    if got := spliceText(tc.before+"!"+tc.after, len(tc.before), len(tc.before)+1, tc.text); got != tc.want {
      t.Errorf("%q | %q | %q spliced as %q, want %q", tc.before, tc.text, tc.after, got, tc.want)
    }
  }

  const (
    cast       = "no-extra-boolean-cast"
    dot        = "dot-notation"
    asConst    = "typescript/prefer-as-const"
    await      = "typescript/await-thenable"
    restricted = "typescript/no-restricted-types"
    condition  = "unicorn/prefer-simple-condition-first"
    solid      = "solid/imports"
    template   = "prefer-template"
    ternary    = "no-unneeded-ternary"
    constraint = "typescript/no-unnecessary-type-constraint"
    number     = "unicorn/prefer-number-properties"
    bind       = "no-extra-bind"
    position   = "unicorn/switch-case-break-position"
  )
  options := map[string]string{
    restricted: `{"types":{"{}":{"message":"Use object.","fixWith":"object"}}}`,
    number:     `{"checkInfinity":true}`,
  }
  // An empty want is a report without an edit. A title makes the edit a
  // suggestion.
  for _, tc := range []struct{ rule, source, want, title string }{
    {cast, "function f() { return!!x?1:2; }", "function f() { return x?1:2; }", ""},
    {cast, "foo\n!!x ? f() : g()", "foo\nx ? f() : g()", ""},
    {cast, "foo\n!!(a || b) ? f() : g()", "", ""},
    {cast, "foo\n!![a].b ? f() : g()", "", ""},
    {cast, "foo;\n!!(a || b) ? f() : g()", "foo;\n(a || b) ? f() : g()", ""},
    // The operand is missing, so nothing can take the place of the cast.
    {cast, "if (!! ) {}", "", ""},
    {cast, "if (Boolean( , )) {}", "", ""},
    {cast, "{ !!(a || b) ? f() : g() }", "{ (a || b) ? f() : g() }", ""},
    {cast, "if (x) !!(a || b) ? f() : g()", "if (x) (a || b) ? f() : g()", ""},
    {cast, "foo\n!!`a`.b ? f() : g()", "", ""},
    {cast, "foo\n!!+x ? f() : g()", "", ""},
    {cast, "foo\n!!-x ? f() : g()", "", ""},
    {cast, "foo\n!!/a/.b ? f() : g()", "", ""},
    {cast, "foo\n!!<T>x ? f() : g()", "", ""},
    {cast, "foo;\n!!+x ? f() : g()", "foo;\n+x ? f() : g()", ""},
    {cast, "switch (x) { case 1: !!(a || b) ? f() : g(); }", "switch (x) { case 1: (a || b) ? f() : g(); }", ""},
    {cast, "a: !!(x || y) ? f() : g()", "a: (x || y) ? f() : g()", ""},
    {cast, "!!{}.a ? f() : g()", "", ""},
    {cast, "!!function () {}.a ? f() : g()", "", ""},
    {cast, "!!async function () {}.a ? f() : g()", "", ""},
    {cast, "!!let[0] ? f() : g()", "", ""},
    {cast, "!!interface.a ? f() : g()", "", ""},
    {cast, "!!abstract.a ? f() : g()", "", ""},
    {cast, "!!letter.a ? f() : g()", "letter.a ? f() : g()", ""},
    {cast, "const h = () => !!{}.a ? 1 : 2;", "", ""},
    {cast, "const h = () => !!a ? 1 : 2;", "const h = () => a ? 1 : 2;", ""},
    {cast, "const h = !!{}.a ? 1 : 2;", "const h = {}.a ? 1 : 2;", ""},
    {cast, "export default !!class {}.a ? 1 : 2;", "", ""},
    {cast, "export default !!a ? 1 : 2;", "export default a ? 1 : 2;", ""},

    {dot, `if (a["b"]in c) d();`, `if (a.b in c) d();`, ""},
    {dot, `if (a["b"] in c) d();`, `if (a.b in c) d();`, ""},
    {dot, `if (a?.["b"]in c) d();`, `if (a?.b in c) d();`, ""},

    {asConst, `let a = "x"as"x";`, `let a = "x"as const;`, ""},
    {asConst, `let a = "x" as("x");`, `let a = "x" as const;`, ""},
    {asConst, `let a = "x" as(("x"))in{};`, `let a = "x" as const in{};`, ""},
    {asConst, `let a = "x" as( "x" );`, `let a = "x" as const ;`, ""},

    {restricted, `let a = x as{};`, `let a = x as object;`, ""},
    {restricted, `let a: {} = x;`, `let a: object = x;`, ""},

    {condition, "function f() { return(a?b:c)&&d?1:2; }", "function f() { return d && (a?b:c)?1:2; }", ""},

    {solid, "import Solid,{render}from\"solid-js\";\n", "import { render } from \"solid-js/web\";\nimport Solid from\"solid-js\";\n", ""},
    {solid, "import { createEffect, render } from \"solid-js\";\r\n", "import { render } from \"solid-js/web\";\r\nimport { createEffect } from \"solid-js\";\r\n", ""},
    {solid, "import { render } from \"solid-js\";\r\nimport { hydrate } from \"solid-js/web\";\r\n", "import { hydrate, render } from \"solid-js/web\";\r\n", ""},
    {solid, "import { createEffect, /* why */ render } from \"solid-js\";\n", "", ""},
    {solid, "import { render /* why */, createEffect } from \"solid-js\";\n", "", ""},
    {solid, "import Solid, { /* why */ render } from \"solid-js\";\n", "", ""},
    {solid, "import /* why */ { render } from \"solid-js\";\nimport { hydrate } from \"solid-js/web\";\n", "", ""},
    {solid, "import { createEffect, render /* why */ } from \"solid-js\";\n", "import { render } from \"solid-js/web\";\nimport { createEffect /* why */ } from \"solid-js\";\n", ""},

    {template, "foo\n\"a\" + b", "", ""},
    {template, "foo;\n\"a\" + b", "foo;\n`a${\"\" + (b)}`", ""},

    {ternary, "const v = a ? true /* why */ : false;", "const v = !!a;", "Simplify the conditional, discarding the comment inside it."},
    {ternary, "const v = a // why\n  ? false : true;", "const v = !a;", "Simplify the conditional, discarding the comment inside it."},
    {ternary, "const v = (a /* why */) ? true : false;", "const v = !!(a /* why */);", ""},
    {ternary, "function f() { return(a)?true:true; }", "function f() { return true; }", ""},
    {ternary, "function f() { return (a)?true:true; }", "function f() { return true; }", ""},

    {await, "async function f() { return +await+1; }", "async function f() { return + +1; }", "Remove unnecessary `await`."},
    {await, "async function f() { return -await+1; }", "async function f() { return -+1; }", "Remove unnecessary `await`."},
    {await, "async function f() { const a = b\nawait (0) }", "", ""},
    {await, "async function f() { const a = b;\nawait (0) }", "async function f() { const a = b;\n (0) }", "Remove unnecessary `await`."},
    {await, "async function f() { b\nawait /* why */ [1] }", "", ""},
    {await, "async function f() { await /* why */ {a: 1} }", "", ""},
    {await, "async function f() { const v = await {a: 1} }", "async function f() { const v =  {a: 1} }", "Remove unnecessary `await`."},
    {await, "async function f() { await function () {} }", "", ""},
    {await, "async function f() { return await\n1 }", "", ""},
    {await, "async function f() { const v = await\n1 }", "async function f() { const v = \n1 }", "Remove unnecessary `await`."},
    {await, "async function* f() { yield await\n1 }", "", ""},
    {await, "async function* f() { yield* await\n[1] }", "async function* f() { yield* \n[1] }", "Remove unnecessary `await`."},

    {constraint, "type F = <A extends /* why */ unknown>(a: A) => A;", "type F = <A>(a: A) => A;", "Remove the constraint, discarding the comment inside it."},
    {constraint, "type F = <A /* why */ extends any>(a: A) => A;", "type F = <A>(a: A) => A;", "Remove the constraint, discarding the comment inside it."},
    {constraint, "type F = <A extends unknown /* why */>(a: A) => A;", "type F = <A /* why */>(a: A) => A;", ""},

    {number, "export {}; void -/* why */Infinity;", "export {}; void Number.NEGATIVE_INFINITY;", "Replace `-Infinity` with `Number.NEGATIVE_INFINITY`, discarding the comment inside it."},
    {number, "export {}; void-Infinity;", "export {}; void Number.NEGATIVE_INFINITY;", ""},

    // A string may hold what opens a comment elsewhere.
    {bind, "const a = (function () {}).bind('http://b');", "const a = (function () {});", ""},
    {bind, "const a = (function () {}).bind(/* why */ 'http://b');", "const a = (function () {});", "Remove the unnecessary binding, discarding the comment inside it."},
    {position, "switch (a) {\n  case 1: {\n    b();\n  } break; case '//': c();\n}", "switch (a) {\n  case 1: {\n    b();\n    break;\n  } case '//': c();\n}", ""},
    {position, "switch (a) {\n  case 1: {\n    b();\n  } break; // why\n}", "", ""},
  } {
    t.Run(tc.rule+" "+tc.source, func(t *testing.T) {
      _, _, findings := runRuleFindingsSnapshot(t, tc.rule, tc.source, json.RawMessage(options[tc.rule]))
      if len(findings) != 1 {
        t.Fatalf("findings = %+v, want 1", findings)
      }
      finding := findings[0]
      edits, suggested := finding.Fix, finding.Suggestions
      if tc.want == "" {
        if len(edits) != 0 || len(suggested) != 0 {
          t.Fatalf("an unsafe rewrite is offered: %+v", finding)
        }
        return
      }
      if tc.title != "" {
        if len(edits) != 0 || len(suggested) != 1 || suggested[0].Title != tc.title {
          t.Fatalf("fix = %+v, suggestions = %+v, want only %q", edits, suggested, tc.title)
        }
        edits = suggested[0].Edits
      }
      if got, _ := applyFindingFixesToText(tc.source, []*Finding{{Fix: edits}}); got != tc.want {
        t.Fatalf("\nsource %q\nwant   %q\ngot    %q", tc.source, tc.want, got)
      }
    })
  }
}
