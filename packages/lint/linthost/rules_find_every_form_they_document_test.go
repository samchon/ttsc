package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRulesFindEveryFormTheyDocument verifies eight rules report each spelling of
// the code that their documents name, and not its near forms.
//
// Each rule once knew one spelling. A computed key made `no-extra-bind` take the
// `this` of a method for that of the function around it, a `;` between members
// hid a static-only class, and `findLastIndex` was no search for an index.
//
//  1. Give each rule the forms it missed.
//  2. Give it near forms that differ in the scope, the operator, the parameters
//     or the receiver.
//  3. Compare the reported text of each source, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TypeScript and returns its findings.
// @evidence contracts/testing.md#independent-expectations The scoping of `this` in ECMAScript and the documents of ESLint and eslint-plugin-unicorn decide every authored row.
// @evidence contracts/testing.md#distinguishing-cases Each rule has a row of forms it must report beside one whose calls depend on their callback, run another method or bind another name.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestRulesFindEveryFormTheyDocument(t *testing.T) {
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"no-extra-bind", "(function () { return { m() { return { [this.x]: 1 }; } }; }).bind(y); (function () { return { m() { const { [this.x]: a } = b; return a; } }; }).bind(z);", []string{
      "(function () { return { m() { return { [this.x]: 1 }; } }; }).bind(y)",
      "(function () { return { m() { const { [this.x]: a } = b; return a; } }; }).bind(z)",
    }},
    {"no-extra-bind", "(function () { return { [this.x]: 1 }; }).bind(y); (function () { return { [this.x]() {} }; }).bind(y); (function () { const { [this.x]: a } = b; return a; }).bind(y);", nil},

    {"unicorn/no-keyword-prefix", "import newA, { b as newC, newD, newE as f } from 'g'; import * as newH from 'i'; import classJ = require('k'); enum newL {} interface newM {} type newN = 1; namespace newO {}", []string{"newA", "newC", "newD", "newH", "classJ", "newL", "newM", "newN", "newO"}},
    {"unicorn/no-keyword-prefix", "import { newA as b } from 'c'; export { newD as e } from 'f'; let g: newH; import i = newJ.k; declare module 'newL' {}", nil},

    {"unicorn/no-static-only-class", "class A { static a() {}; } class B { ; static b = 1; }", []string{"class A { static a() {}; }", "class B { ; static b = 1; }"}},
    {"unicorn/no-static-only-class", "class A { ; } class B { static b() {}; c() {} }", nil},

    {"unicorn/prefer-array-index-of", "a.findLastIndex((b) => b === 1); a.findIndex((b) => b === c); a.findIndex((b) => c() === b); a?.findIndex(function (b) { return b === c; }); a.findIndex((b) => (b) === this.c);", []string{
      "a.findLastIndex((b) => b === 1)", "a.findIndex((b) => b === c)", "a.findIndex((b) => c() === b)",
      "a?.findIndex(function (b) { return b === c; })", "a.findIndex((b) => (b) === this.c)",
    }},
    // The inner functions have a parameter, a `this` and `arguments` of their own.
    {"unicorn/prefer-array-index-of", "a.findIndex((b) => b === ((b) => b)(1)); a.findIndex(function (b) { return b === function () { return this === arguments[0]; }; });", []string{
      "a.findIndex((b) => b === ((b) => b)(1))", "a.findIndex(function (b) { return b === function () { return this === arguments[0]; }; })",
    }},
    {"unicorn/prefer-array-index-of", "a.findIndex((b) => b === b.c); a.findIndex((b) => b === b); a.findIndex((b) => b === (b as typeof b)); a.findIndex((b, c) => b === c); a.findIndex(({ b }) => b === 1); a.findIndex((...b) => b === c); a.findIndex((b) => b == c); a.findIndex((b) => c === 1);", nil},
    {"unicorn/prefer-array-index-of", "a.findIndex(function d(b) { return b === d; }); a.findIndex(function (b) { return b === arguments.length; }); a.findIndex(function (b) { return b === (() => this.c)(); }); a.findIndex?.((b) => b === c); a.findLast((b) => b === c); a.findIndex((b) => b === c, d); a.findIndex((b) => { c(); return b === c; });", nil},

    {"unicorn/prefer-array-flat", "[].concat(a, b); a.reduce((b, c) => b.concat(c), []); a?.reduce((b, c) => [...b, ...c], []); a.flatMap((b) => b); [].concat.apply([], a); [].concat.call([], ...a); Array.prototype.concat.apply([], a);", []string{
      "[].concat(a, b)", "a.reduce((b, c) => b.concat(c), [])", "a?.reduce((b, c) => [...b, ...c], [])", "a.flatMap((b) => b)",
      "[].concat.apply([], a)", "[].concat.call([], ...a)", "Array.prototype.concat.apply([], a)",
    }},
    {"unicorn/prefer-array-flat", "_.flatten(a); lodash.flatten(a); underscore.flatten(a); const B = [a]; B.flatMap((c) => c); const d = f(); d.flatMap((c) => c);", []string{
      "_.flatten(a)", "lodash.flatten(a)", "underscore.flatten(a)", "B.flatMap((c) => c)", "d.flatMap((c) => c)",
    }},
    {"unicorn/prefer-array-flat", "a.concat(b); [1].concat(a); [].concat(); a.reduce((b, c) => b.concat(c)); a.reduce((b, c) => b.concat(c), [1]); a.reduce((b, c) => c.concat(b), []); a.reduce((b, c) => [...b, c], []); a.reduce((b, c) => [...c, ...b], []); a.reduce((b, c) => b.concat(c, d), []); a.reduce((b, c, d) => b.concat(c), []); a.reduce(async (b, c) => b.concat(c), []);", nil},
    {"unicorn/prefer-array-flat", "a.flatMap((b) => c); a.flatMap(async (b) => b); a.flatMap((b) => b, c); a.flatMap((b, c) => b); Effect.flatMap((b) => b); const e = new Set(); e.flatMap((b) => b); const f = { flatMap() {} }; f.flatMap((b) => b);", nil},
    {"unicorn/prefer-array-flat", "[].concat.apply(a, b); [].concat.call([], a); [].concat.apply([], ...a); a.concat.apply([], b); _.flatten(a, b); _.flatten(...a); b.flatten(a); { const Array = c; Array.prototype.concat.apply([], a); }", nil},

    {"unicorn/prefer-switch", "if (a === 1) {} else if (a === 2) {} else if (a === 3) {} else if (b) {}", []string{"if (a === 1) {} else if (a === 2) {} else if (a === 3) {} else if (b) {}"}},
    {"unicorn/prefer-switch", "if (b) {} else if (a === 1) {} else if (a === 2) {} else if (a === 3) {}", []string{"if (a === 1) {} else if (a === 2) {} else if (a === 3) {}"}},
    {"unicorn/prefer-switch", "if (b === 1) {} else if (b === 2) {} else if (a === 1) {} else if (a === 2) {} else if (b === 3) {}", nil},

    {"unicorn/prefer-export-from", "export { b }; import a, { b, c as d } from 'e'; import f, * as g from 'h'; export { d }; export { a, f, g }; export { b as i };", []string{"export { b };"}},

    {"unicorn/prefer-classlist-toggle", "a ? b.classList.add(c) : b.classList.remove(c); const d = a ? (b.classList.remove('e')) : b.classList.add('e');", []string{
      "a ? b.classList.add(c) : b.classList.remove(c)", "a ? (b.classList.remove('e')) : b.classList.add('e')",
    }},
    {"unicorn/prefer-classlist-toggle", "a ? b.classList.add(c) : b.classList.remove(d); a ? b.classList.add(c) : d; a ? b.classList.add(c) : b.classList?.remove(c); b.classList[a ? 'add' : 'remove'](c);", nil},
  } {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSFile(t, "/virtual/main.ts", row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s finds %q in %q, want %q", row.rule, got, row.source, row.want)
    }
  }
}
