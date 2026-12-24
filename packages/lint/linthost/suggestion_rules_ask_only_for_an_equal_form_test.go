package linthost

import (
  "encoding/json"
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestSuggestionRulesAskOnlyForAnEqualForm verifies suggestion rules report a
// form only when the one they propose means the same.
//
// `a.b.call(undefined)` and `a.b()` differ in `this`, and `["__proto__"]` and
// `__proto__` differ in what they set. A user who follows such a report breaks
// the program, while a skipped twin leaves the pattern the rule exists for.
//
//  1. Run each rule on silent and reported forms.
//  2. Require the exact text of every finding, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings.
// @evidence contracts/testing.md#independent-expectations The run-time meaning of each authored form and of its rewrite decides the row, as ESLint documents it.
// @evidence contracts/testing.md#distinguishing-cases Receivers, reserved keys, list positions and operators stand beside the nearest form whose rewrite is not equal.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestSuggestionRulesAskOnlyForAnEqualForm(t *testing.T) {
  for _, row := range []struct {
    rule, source, options string
    want                  []string
  }{
    {"no-useless-call", "f.call(undefined, 1); f.call(null); (0, f).call(void 0); f.apply(undefined, [1]);", "", []string{"f.call(undefined, 1)", "f.call(null)", "(0, f).call(void 0)", "f.apply(undefined, [1])"}},
    {"no-useless-call", "a.b.call(a, 1); a.b.c.call(a.b); a[0].b.apply(a[0], [1]); this.b.call(this);", "", []string{"a.b.call(a, 1)", "a.b.c.call(a.b)", "a[0].b.apply(a[0], [1])", "this.b.call(this)"}},
    {"no-useless-call", "a.b.call(undefined, 1); a.b.call(null); a.b.call(c); f.call(a); f.call(); f.apply(undefined, list); f.apply(undefined); f().b.call(f()); super_.call; a.b.call(a as B); a!.b.call(a);", "", nil},
    {"prefer-spread", "f.apply(null, list); f.apply(undefined, list); a.b.apply(a, list);", "", []string{"f.apply(null, list)", "f.apply(undefined, list)", "a.b.apply(a, list)"}},
    {"prefer-spread", "a.b.apply(null, list); a.b.apply(c, list); f.apply(null, [1]); f.apply(null, ...list); f.apply(null); f.apply(a, list); f.call(null, list);", "", nil},
    // Brackets name the same method.
    {"no-useless-call", "f['call'](undefined, 1); a.b['apply'](a, [1]); f[call](undefined);", "", []string{"f['call'](undefined, 1)", "a.b['apply'](a, [1])"}},
    {"prefer-spread", "f['apply'](null, list); f[apply](null, list);", "", []string{"f['apply'](null, list)"}},

    {"no-useless-computed-key", "f({ ['a']: 1, [1]: 1, [('b')]() {}, get ['c']() { return 1; }, set ['c'](v) {} });", "", []string{"['a']", "[1]", "[('b')]", "['c']", "['c']"}},
    {"no-useless-computed-key", "class A { ['a'] = 1; static ['constructor']() {} ['prototype']() {} get ['b']() { return 1; } } const { ['c']: d } = e;", "", []string{"['a']", "['constructor']", "['prototype']", "['b']", "['c']"}},
    {"no-useless-computed-key", "f({ ['__proto__']: 1, [a]: 1, [`${a}`]: 1, [`a`]: 1, [1n]: 1, b: 1 }); class A { ['constructor']() {} static ['prototype']() {} static ['constructor'] = 1; } const { d } = e;", "", nil},

    {"operator-assignment", "x = x - 1; x = x % 2; x = x << 1; x = x >> 1; x = x >>> 1; x = (x + 1); a.b = a['b'] ** 2; x = y * x; x = y | x;", "", []string{"x = x - 1", "x = x % 2", "x = x << 1", "x = x >> 1", "x = x >>> 1", "x = (x + 1)", "a.b = a['b'] ** 2", "x = y * x", "x = y | x"}},
    {"operator-assignment", "x = y - x; x = 'a' + x; x = x && y; x = x == y; f().a = f().a + 1; x = y + 1; x += x + 1; x = x;", "", nil},
    {"operator-assignment", "x = x! + 1; x = (x as number) + 1; x = y * x!; a.b = a!.b - 1; x = <number>x + 1;", "", nil},

    {"no-multi-assign", "a = b = 1; a += b = 1; const c = d = 1; class A { e = f = 1; } g = (h = 1);", "", []string{"a = b = 1", "a += b = 1", "c = d = 1", "e = f = 1;", "g = (h = 1)"}},
    {"no-multi-assign", "a = 1; const b = 1; let c; a = b === c; f(a = 1); class A { g; }", "", nil},

    {"no-return-assign", "function f() { return ok ? a = 1 : b; } () => [a = 1];", "", []string{"return ok ? a = 1 : b;", "() => [a = 1]"}},
    {"no-return-assign", "function f() { return ok && (a = 1); } function g() { return () => { a = 1; }; } () => class { b() { a = 1; } }; (a = 1) => a;", "", nil},
    {"no-return-assign", "function f() { return g(a = 1); } () => g(a = 1); () => new A(a = 1);", "", nil},
    {"no-return-assign", "() => g(a = 1, b); () => g(a = 1,); () => g([a = 1]);", "", []string{"() => g(a = 1, b)", "() => g(a = 1,)", "() => g([a = 1])"}},
    {"no-return-assign", "function f() { return ok && (a = 1); } () => g(a = 1);", `"always"`, []string{"return ok && (a = 1);", "() => g(a = 1)"}},

    {"no-sequences", "a, b, c; if (a, b) {} for (; a, b; ) {} () => (a, b);", "", []string{"a, b, c", "a, b", "a, b", "a, b"}},
    {"no-sequences", "for (i = 0, j = 0, k = 0; ; i++, j++, k++) {} (a, b, c); if ((a, b)) {} () => ((a, b)); f(a, b); const c = (a, b);", "", nil},

    {"vars-on-top", "import 'a'; import b = require('b'); 'use strict'; var c; let d; export var e; f(); var g;", "", []string{"var g;"}},
    {"vars-on-top", "'use strict'; var a; import 'b'; var c; 'd'; var e;", "", []string{"var c;", "var e;"}},
    {"vars-on-top", "function f() { 'use strict'; var a; for (var b = 0; ; ) {} for (var c of a) {} { var d; } }", "", []string{"var b = 0", "var c", "var d;"}},
    {"vars-on-top", "class A { static { var a; } } namespace N { var b; } for (let c = 0; ; ) {}", "", nil},
    {"vars-on-top", "f(); declare var a: 1; declare global { var b: 1; } declare namespace N { let c: 1; var d: 1; }", "", nil},

    {"require-yield", "function* f() { a; } f(function* () { () => 1; }); class A { *b() { return 1; } }", "", []string{"function* f() { a; }", "function* () { () => 1; }", "*b() { return 1; }"}},
    {"require-yield", "function* f() {} function* g() { if (a) { yield; } } function h() { a; } declare function* i(): any;", "", nil},
    // The generator evaluates the key of a method and its decorator, not its body.
    {"require-yield", "function* f() { a({ [yield]() {} }); } function* g() { class A { @(yield) b() {} } }", "", nil},
    {"require-yield", "function* f() { a(function* () { yield; }); }", "", []string{"function* f() { a(function* () { yield; }); }"}},

    {"no-regex-spaces", "f(/a  b/, /[a]  b/, /a   /, /[[a]  b/);", "", []string{"/a  b/", "/[a]  b/", "/a   /", "/[[a]  b/"}},
    {"no-regex-spaces", "f(/[[a]  b]/v, /[a  b]/, /[[a  b]/, /\\[ a /, /a \\ b/, /a\\ \\ b/, /a {2}/, /][a  b]/, /a  +b/, /a  ?b/, /a  *b/, /a  {2}b/);", "", nil},
    {"no-regex-spaces", "f(/a\\  b/, / \\  /, /\\[  \\]/);", "", []string{"/a\\  b/", "/ \\  /", "/\\[  \\]/"}},
    {"no-regex-spaces", "f(/a   +b/, /  /, new RegExp('a  b'), RegExp('a   +b', 'g'), new globalThis.RegExp('a  b'), RegExp('[[a]  b'));", "", []string{"/a   +b/", "/  /", "new RegExp('a  b')", "RegExp('a   +b', 'g')", "new globalThis.RegExp('a  b')", "RegExp('[[a]  b')"}},
    {"no-regex-spaces", "new RegExp; RegExp(); RegExp(a); RegExp('a  b', c); RegExp(`a  b`); RegExp('[[a]  b]', 'v'); RegExp('a \\x20b'); RegExp('a  +b'); new A('a  b'); a.RegExp('a  b'); function f(RegExp) { new RegExp('a  b'); }", "", nil},

    {"no-undefined", "f(undefined, { undefined, [undefined]: 1, a: undefined });", "", []string{"undefined", "undefined", "undefined", "undefined"}},
    {"no-undefined", "a.undefined; f({ undefined: 1 }); class A { undefined = 1; } class B { undefined() {} } class C { get undefined() { return 1; } } enum E { undefined } interface I { undefined: 1; }", "", nil},
    {"no-undefined", "function f(undefined) {} const undefined = 'a'; import { undefined } from 'b'; const { c: undefined } = d; class undefined {} f(({ undefined }) => 1);", "", []string{"undefined", "undefined", "undefined", "undefined", "undefined", "undefined"}},
    {"no-undefined", "undefined: for (;;) { if (undefined) break undefined; continue undefined; }", "", []string{"undefined"}},
    {"no-undefined", "export * as undefined from 'a'; let b: C.undefined; let d: undefined.E;", "", []string{"undefined"}},
    {"no-undefined", "const { undefined: a } = b; let c: undefined; import { undefined as d } from 'e'; export { a as undefined }; export { undefined as f } from 'e'; type G = (undefined: string, { h: undefined }: any) => void;", "", nil},

    {"no-shadow-restricted-names", "const { a: NaN, eval } = b; const [Infinity] = b; f(function arguments() {}); try {} catch (undefined) {}", "", []string{"a: NaN", "eval", "Infinity", "function arguments() {}", "undefined"}},
    {"no-shadow-restricted-names", "import NaN, { a as Infinity } from 'a'; import * as undefined from 'b'; class eval {}", "", []string{"NaN, { a as Infinity }", "a as Infinity", "* as undefined", "class eval {}"}},
    {"no-shadow-restricted-names", "function f(arguments) {} f((eval) => 1); f(function ({ a: NaN }) {}); for (const undefined of a) {} { let undefined; undefined = 1; } { let undefined = 1; }", "", []string{"arguments", "eval", "a: NaN", "undefined", "undefined", "undefined = 1"}},
    {"no-shadow-restricted-names", "type F = (arguments: string[]) => void; interface I { a(eval: any): void; [NaN: string]: any; } declare function f(eval: any, { a: NaN }: any): void; let undefined; { undefined; }", "", nil},
    {"no-undefined", "export { undefined };", "", []string{"undefined"}},
    {"no-shadow-restricted-names", "var undefined = 1; var undefined; for (const undefined in a) {} { let undefined; { let undefined; undefined = 1; } }", "", []string{"undefined = 1", "undefined", "undefined", "undefined"}},
    {"no-shadow-restricted-names", "const { NaN: a, b = undefined } = c; f(NaN); class A { undefined = 1; }", "", nil},
    {"no-shadow-restricted-names", "const globalThis = a; globalThis.b; f({ globalThis: 1 });", "", []string{"globalThis = a"}},

    {"no-alert", "alert(); window.confirm(); globalThis['prompt']();", "", []string{"alert()", "window.confirm()", "globalThis['prompt']()"}},
    {"no-alert", "a.alert(); window.open(); window[alert](); window.alert;", "", nil},
    {"no-alert", "import { confirm } from 'a'; import b, { type prompt } from 'b'; confirm(); prompt(); { const alert = b; alert(); } alert(); this.alert();", "", []string{"prompt()", "alert()"}},
    {"no-alert", "function f(window) { window.alert(); globalThis.alert(); } this.alert(); class A { prompt() { this.prompt(); } }", "", []string{"globalThis.alert()", "this.alert()"}},
    {"no-alert", "declare const window: any; declare function confirm(): void; window.alert(); confirm();", "", []string{"window.alert()", "confirm()"}},

    {"no-delete-var", "delete a; delete (b); delete c.d;", "", []string{"delete a", "delete (b)"}},
  } {
    engine, err := newRuleSnapshotEngine(row.rule, json.RawMessage(row.options))
    if err != nil {
      t.Fatal(err)
    }
    findings := engine.Run([]*shimast.SourceFile{parseTS(t, row.source)}, nil)
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
}
