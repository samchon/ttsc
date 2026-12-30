package linthost

import (
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestCoreRulesFollowPathsScopesAndSizes verifies the core rules that judge a
// whole function or file: which statements a path reaches, which scope owns a
// name, how large a function is, and whether the asked rewrite is possible.
//
// Each of these rules once had a reduced picture of its own. A `break` nobody
// reaches, a namespace, an `else if` or a minus sign then changed the result.
//
//  1. Run each rule on the forms it must report and on their nearest twins.
//  2. Require the exact text of every finding, in order.
//  3. For the limits, build the last accepted and the first reported size.
//  4. Require the words of the rules that name the form they found.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings.
// @evidence contracts/testing.md#independent-expectations ECMAScript control flow, scoping and the default limits ESLint documents decide each authored row.
// @evidence contracts/testing.md#distinguishing-cases Every silent form stands beside the nearest form that must be reported, and every limit is met once and exceeded once.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestCoreRulesFollowPathsScopesAndSizes(t *testing.T) {
  type row struct {
    rule, source string
    want         []string
  }
  rows := []row{
    // Paths.
    {"consistent-return", "function f(k) { switch (k) { case 1: return 1; break; default: return 2; } }", nil},
    {"consistent-return", "function f() { outer: for (;;) { for (;;) { if (a) return 1; continue outer; } } }", nil},
    {"consistent-return", "function f() { do { return 1; } while (a); }", nil},
    {"consistent-return", "function f() { while (1) { if (a) return 1; } }", nil},
    {"consistent-return", "function f() { a: { if (b) break a; return 1; } return 2; }", nil},
    {"consistent-return", "function f() { try { return 1; } catch { a(); } }", nil},
    {"consistent-return", "function f() { a: { if (b) break a; return 1; } }", []string{"function f() { a: { if (b) break a; return 1; } }"}},
    {"consistent-return", "function f() { outer: for (;;) { for (;;) { if (a) return 1; break outer; } } }", []string{"function f() { outer: for (;;) { for (;;) { if (a) return 1; break outer; } } }"}},
    {"consistent-return", "function F() { if (a) return b; } (function É() { if (a) return b; });", nil},
    {"consistent-return", "function F() { if (a) return b; return; }", []string{"function F() { if (a) return b; return; }"}},
    {"consistent-return", "class A { F() { if (a) return b; } }", []string{"F() { if (a) return b; }"}},
    {"consistent-return", "(function () { if (a) return b; });", []string{"function () { if (a) return b; }"}},
    {"consistent-return", "function f() { try { return b(); } catch { a(); } }", []string{"function f() { try { return b(); } catch { a(); } }"}},

    {"getter-return", "class A { get b() { outer: for (const a of c) { for (;;) { continue outer; } } return 1; } }", nil},
    {"getter-return", "class A { get b() { a: { if (c) break a; return 1; } return 2; } }", nil},
    {"getter-return", "class A { get b() { a: do { if (c) continue a; return 1; } while (true); } }", nil},
    {"getter-return", "class A { get b() { a: for (;;) { d: for (;;) { if (c) return 1; continue a; } } } }", nil},
    {"getter-return", "class A { get b() { a: { if (c) break a; return 1; } } }", []string{"get b() { a: { if (c) break a; return 1; } }"}},
    {"getter-return", "class A { get b() { a: do { if (c) continue a; return 1; } while (d); } }", []string{"get b() { a: do { if (c) continue a; return 1; } while (d); }"}},
    {"getter-return", "class A { get b() { a: do { d: { if (c) break d; if (e) continue a; } return 1; } while (true); } }", nil},
    {"getter-return", "class A { get b() { a: return 1; } get c() { a: d(); } }", []string{"get c() { a: d(); }"}},
    // As in ESLint, only the test of a loop is folded.
    {"getter-return", "class A { get b() { if (true) { return 1; } } get c() { if (true) { return 1; } else { return 2; } } }", []string{"get b() { if (true) { return 1; } }"}},
    {"getter-return", "class A { get b() { if (false) { d(); } else { return 1; } } get c() { while (false) { d(); } return 1; } }", []string{"get b() { if (false) { d(); } else { return 1; } }"}},
    {"getter-return", "class A { get b() { switch (c) { case 1: d(); default: return 1; } } }", nil},
    {"getter-return", "class A { get b() { switch (c) { case 1: return 1; default: d(); } } }", []string{"get b() { switch (c) { case 1: return 1; default: d(); } }"}},

    {"no-else-return", "function f() { if (a) { if (b) return 1; else return 2; } else { c(); } }", []string{"{ c(); }", "return 2;"}},
    {"no-else-return", "function f() { if (a) { if (b) { c(); return 1; } else { return 2; } } else { d(); } }", []string{"{ d(); }", "{ return 2; }"}},
    {"no-else-return", "function f() { if (a) { if (b) { c(); } else { return 2; } } else { d(); } }", nil},
    {"no-else-return", "function f() { if (a) { if (b) {} else return 2; if (c) return 3; } else { d(); } }", nil},

    {"getter-return", "Object.defineProperty(a, 'b', { get() { c(); } }); Object.defineProperty(a, 'b', { get: function () { c(); } }); Reflect['defineProperty'](a, 'b', ({ 'get': () => { c(); } } as D));", []string{"get() { c(); }", "get: function () { c(); }", "'get': () => { c(); }"}},
    {"getter-return", "Object.defineProperties(a, { b: { get() { c(); } } }); Object.create(a, { b: { get() { d(); } } });", []string{"get() { c(); }", "get() { d(); }"}},
    {"getter-return", "Object.defineProperty(a, 'b', { get() { return 1; }, set() {} }); Object.defineProperty(a, 'b', { get: () => c }); Object.defineProperty(a, 'b', { get: c });", nil},
    {"getter-return", "Object.defineProperty({ get() {} }, 'b', c); Object.defineProperties(a, { get() {} }); f({ get() {} }); f(a, 'b', { get() {} }); function g(Object) { Object.defineProperty(a, 'b', { get() {} }); }", nil},

    {"no-setter-return", "class A { set b(c) { if (d) { return c; } } }", []string{"return c;"}},
    {"no-setter-return", "Object.defineProperty(a, 'b', { set(c) { return d; } }); Object.defineProperty(a, 'b', { set: function (c) { return e; } }); Object.defineProperty(a, 'b', { set: (c) => g(c) });", []string{"return d;", "return e;", "g(c)"}},
    {"no-setter-return", "class A { set b(c) { if (d) return; e(() => { return c; }); } } f({ set(c) { return c; }, get: () => c }); Object.defineProperty(a, 'b', { set: (c) => { d(c); }, get() { return 1; } });", nil},

    // A jump leaves no function and no static block, so a label there is another one.
    {"no-unused-labels", "a: for (;;) { f(() => { a: for (;;) { break a; } }); } b: { class A { static { b: { break b; } } } }", []string{"a", "b"}},
    {"no-unused-labels", "a: for (;;) { for (;;) { if (c) { continue a; } } } b: { try { break b; } finally { d(); } }", nil},

    {"no-unreachable", "switch (a) { case 1: f(); break; g(); default: break; h(); }", []string{"g();", "h();"}},
    {"no-unreachable", "function f() { if (a) { return 1; } else { return 2; } g(); }", []string{"g();"}},
    {"no-unreachable", "for (;;) {} f();", []string{"f();"}},
    {"no-unreachable", "do { throw a; } while (b); f();", []string{"f();"}},
    {"no-unreachable", "function f() { try { a(); } finally { return; } g(); }", []string{"g();"}},
    {"no-unreachable", "function f() { switch (a) { case 1: return; default: throw b; } g(); }", []string{"g();"}},
    {"no-unreachable", "a: { break a; f(); } g();", []string{"f();"}},
    {"no-unreachable", "function f() { return; { return; g(); } h(); }", []string{"{ return; g(); } h();"}},
    {"no-unreachable", "function f() { return; a(() => { return; g(); }); }", []string{"a(() => { return; g(); });", "g();"}},
    {"no-unreachable", "function f() { a: { return; } g(); }", []string{"g();"}},
    {"no-unreachable", "while (true) {} f();", []string{"f();"}},
    {"no-unreachable", "do {} while (true); f();", []string{"f();"}},
    {"no-unreachable", "function f() { try { return; } catch { return; } h(); }", []string{"h();"}},
    {"no-unreachable", "throw a; class A { static { throw b; c(); } }", []string{"class A { static { throw b; c(); } }", "c();"}},
    {"no-unreachable", "while (true) { if (a) break; } f(); do { if (b) continue; } while (c); g();", nil},
    {"no-unreachable", "function f() { if (a) { return; } g(); if (b) return; else h(); i(); }", nil},
    {"no-unreachable", "function f() { try { return b(); } catch {} h(); }", nil},
    {"no-unreachable", "function f() { switch (a) { case 1: return; case 2: throw b; } g(); }", nil},

    // Scopes.
    {"no-shadow", "function f() { if (a) { var x = 1; } else { var x = 2; } }", nil},
    {"no-shadow", "namespace A { const x = 1; } function f() { const x = 2; }", nil},
    {"no-shadow", "switch (a) { case 1: const x = 1; } function f() { const x = 2; }", nil},
    {"no-shadow", "for (let i = 0; ; ) {} for (let i of a) {} class A { static { var b; } static { var b; } }", nil},
    {"no-shadow", "const a = function a() {}; const b = class b {};", nil},
    {"no-shadow", "function f() { const a = 1; } const a = 2;", nil},
    {"no-shadow", "const a = 1; function f(a: string): void; function f(b: any) {} type T = (a: string) => void; declare module 'm' { const a: 1; }", nil},
    {"no-shadow", "import type { a } from 'm'; import { type b } from 'm'; function f(a, b) {}", nil},
    {"no-shadow", "const { a, b: [c] } = d; function f(a, { c }) {}", []string{"a", "c"}},
    {"no-shadow", "import d, { a as b } from 'm'; import * as n from 'm'; () => { let d, b, n, a; };", []string{"d", "b", "n"}},
    {"no-shadow", "import a = require('m'); import type b = require('m'); function f(a, b) {}", []string{"a"}},
    {"no-shadow", "enum E {} function f() { let E; }", []string{"E"}},
    {"no-shadow", "for (let i = 0; ; ) { for (let i of a) {} }", []string{"i"}},
    {"no-shadow", "try {} catch (e) { f((e) => 1); }", []string{"e"}},
    {"no-shadow", "function f() { let g; } function g() {}", []string{"g"}},
    {"no-shadow", "const a = 1; { function a() {} }", []string{"a"}},
    {"no-shadow", "f(function g() { let g; });", []string{"g"}},
    {"no-shadow", "function f(x) { return (x) => x; }", []string{"x"}},
    {"no-shadow", "let a: number = 1; () => { let a: string = 'b'; };", []string{"a"}},
    {"no-shadow", "namespace A { class A {} } namespace B {} function f(B) {}", nil},
    {"no-shadow", "namespace A { export type B = 1; } class A {} function f() { let A; }", []string{"A"}},
    {"no-shadow", "const A = 1; { namespace A {} }", nil},

    {"no-redeclare", "namespace A { export var x = 1; } namespace B { export var x = 2; }", nil},
    {"no-redeclare", "class A { static { var b; } static { var b; } }", nil},
    {"no-redeclare", "class A { static { var b; { var b; } } }", []string{"var b;"}},
    {"no-redeclare", "namespace A { var x; { var x; } }", []string{"var x;"}},
    {"no-redeclare", "var a; var { a } = b;", []string{"var { a } = b;"}},
    {"no-redeclare", "var a; for (var [{ c: a = 1 }, ...d] of e) {}", []string{"[{ c: a = 1 }, ...d]"}},
    {"no-redeclare", "function f({ a, b: [c] }) { var a; { var { c } = g; } }", []string{"var a;", "var { c } = g;"}},
    {"no-redeclare", "var a; var { a: b, c: { d } } = e; { let { a } = e; } function f({ a }) { var b; }", nil},
    {"no-redeclare", "if (x) { var a; } var a = 1;", []string{"var a = 1;"}},
    {"no-redeclare", "function f() { for (var a of b) {} function a() {} { var a = 1; } }", []string{"function a() {}", "var a = 1;"}},
    {"no-ex-assign", "try {} catch (e) { () => { var { e } = b; e = 1; }; }", nil},

    // Rewrites that the code can take.
    {"no-magic-numbers", "const a = -5, b = +5, c = 5 as const, d = (-5); enum E { A = -5 } parseInt(a, 10); Number.parseInt(a, 16); a[2]; f(-1);", nil},
    {"no-magic-numbers", "let a = -5; f(5); parseInt(10, b); g(a, 10); const b = 5 * c; d = a.b * 6;", []string{"-5", "5", "10", "10", "5", "6"}},
    {"no-magic-numbers", "f({ a: 5, b: (-5), c: 5 as const, 6: a, 7() {}, [8]: b, [9]() {} }); a.b = 5; a[b] += 5; const { 5: c } = a; f(0n, -1n);", nil},
    {"no-magic-numbers", "<C size={5} data={f(6)}>{7}</C>;", []string{"6"}},
    {"no-magic-numbers", "a = 5; (a) = 6; [a.b = 7] = c; ({ a = 8 } = c); const { b = 9 } = c; f({ a: 10 + b }); class A { c = 11; [12]() {} }", []string{"5", "6", "7", "8", "9", "10", "11", "12"}},
    {"no-magic-numbers", "for ([a.b = 5] of c); for ({ d: a.b = 6 } of c); for (a of b) a.b = 7;", []string{"5", "6"}},
    {"no-magic-numbers", "a[4294967294]; a[+2]; a[5n]; a[-5]; a[2.5]; a[4294967295]; f(5n, -6n);", []string{"-5", "2.5", "4294967295", "5n", "-6n"}},
    {"typescript/no-magic-numbers", "const a = 60, b = -5; a[2]; parseInt(a, 10); enum E { A = -5 } f({ a: 5 }); a.b = 5; f(1n, 0n, -1n);", nil},
    {"typescript/no-magic-numbers", "let a = -5; f(5); f(5n);", []string{"-5", "5", "5n"}},
    {"typescript/no-magic-numbers", "type A = 5 | -6; let b: B<7>; let c: D[8]; f<9n>(b as 10);", nil},
    {"prefer-destructuring", "const a = b?.a; const c = b?.d.c; const e = f?.[0]; { using a = b.a; }", nil},
    {"prefer-destructuring", "const a = b.a; const c = b[0];", []string{"a = b.a", "c = b[0]"}},
    {"prefer-destructuring", "a = b.a; (c) = b[0]; d.e = b[1];", []string{"a = b.a", "(c) = b[0]", "d.e = b[1]"}},
    {"prefer-destructuring", "a = b.c; a.b = c.b; a += b.a; a = b?.a; [a = b.a] = c; ({ d: a = b.a } = c); a = b[1.5]; const e = b[1.5]; [a] = b[0]; const g = h().g; const i = j[k];", nil},
    {"prefer-destructuring", "for ([a = b.a] of c); for ({ d: a = b.a } of c); for (a of c) a = b.a;", []string{"a = b.a"}},
    {"prefer-arrow-callback", "f(function () { return () => this.a; }); f(function () { () => arguments; }); f(function () { new.target; }); f(function (a = this) {}); f(function (this: A) {});", nil},
    {"prefer-arrow-callback", "f(function g() { return function () { g(); }; });", nil},
    {"prefer-arrow-callback", "f(function () { return function () { this; arguments; new.target; }; }); f(function g() { a.g; a.arguments; }); f(function () { import.meta; });", []string{"function () { return function () { this; arguments; new.target; }; }", "function g() { a.g; a.arguments; }", "function () { import.meta; }"}},
    {"prefer-arrow-callback", "f(function g() { return { g: 1, arguments: 2 }; });", []string{"function g() { return { g: 1, arguments: 2 }; }"}},
    {"prefer-arrow-callback", "f(function g(g) { return g; });", []string{"function g(g) { return g; }"}},
    {"prefer-arrow-callback", "f(function (arguments) { return arguments; }); f(a && function () {});", []string{"function (arguments) { return arguments; }", "function () {}"}},
    {"prefer-arrow-callback", "function g(arguments) { f(function () { return arguments; }); }", nil},
    {"prefer-arrow-callback", "f(a || function () { b; }); f(a ? (function () { c; }) : d); new F(a, a ?? function () { e; });", []string{"function () { b; }", "function () { c; }", "function () { e; }"}},
    {"prefer-arrow-callback", "f(function () { this.a; }.bind(this)); f(a || (function () { this.b; }).bind(this));", []string{"function () { this.a; }", "function () { this.b; }"}},
    {"prefer-arrow-callback", "f(function () { this.a; }.bind(b)); f(function () { this.a; }.bind(this, b)); f(function () { arguments; }.bind(this)); f(function () { this.a; }.bind(b).bind(this));", nil},
    {"prefer-arrow-callback", "f(function () {}.name); f(function () {}.bind); f(function () {}.call(a)); f((a, function () {})); f([function () {}]); f(function* () {}); (function () {})(); const h = function () {}.bind(this);", nil},
    {"no-useless-assignment", "function f() { let x; x = 1; x = g(); function g() { return x; } }", nil},
    {"no-useless-assignment", "function* f() { let x; const h = () => x; x = 1; x = new g(); h(); x = 2; x = g`a`; h(); x = 3; x = yield; }", nil},
    {"no-useless-assignment", "function f() { let x; try { x = 1; x = g(); } catch { return x; } }", nil},
    {"no-useless-assignment", "let x; function f() { x = 1; x = g(); } { x = 1; x = g(); }", nil},
    {"no-useless-assignment", "function f() { let x; x = 1; x = g(); return x; } async function h(y) { y = 1; y = await a; } function i() { z = 1; z = 2; }", []string{"x = 1;", "y = 1;", "z = 1;"}},
    {"no-new-symbol", "import { Symbol } from 'm'; new Symbol();", nil},
    {"no-new-symbol", "function f(Symbol) { new Symbol(); }", nil},
    {"no-new-symbol", "declare const Symbol: any; new Symbol(); new (Symbol)('a');", []string{"new Symbol()", "new (Symbol)('a')"}},
    {"no-new-symbol", "interface Symbol {} new Symbol();", []string{"new Symbol()"}},
    {"no-console", "import console from 'm'; console.log(a);", nil},
    {"no-console", "for (const console of a) console.log(b);", nil},
    {"no-console", "try {} catch (console) { console.log(a); }", nil},
    {"no-console", "if (a) { var console = b; } console.log(c);", nil},
    {"no-console", "(function console() { console.log(a); });", nil},
    {"no-console", "namespace console { export const log = 1; } console.log;", nil},
    {"no-console", "namespace A.console { export const log = 1; } console.log;", []string{"console.log"}},
    {"no-console", "type console = 1; console.log(a);", []string{"console.log"}},
    {"no-console", "console; f(console); a.console.log(b);", nil},
    {"no-console", "f(console.log); const log = console.log; console.log = a;", []string{"console.log", "console.log", "console.log"}},
    {"no-console", "declare const console: any; console['log'](a); console?.log(a); (console).log(a);", []string{"console['log']", "console?.log", "(console).log"}},

    // Sizes.
    {"max-depth", "function f() { if (a) {} else if (b) {} else if (c) {} else if (d) {} else if (e) {} else if (g) {} }", nil},
    {"max-depth", "function f() { if (a) { try {} catch { if (b) { if (c) {} } } } }", nil},
    {"max-depth", "function f() { if (a) { try {} catch { if (b) { if (c) { if (d) {} } } } } }", []string{"if (d) {}"}},
  }

  repeat := strings.Repeat
  for _, construct := range []string{
    "for (;;) {}", "for (a of b) {}", "for (a in b) {}", "while (a) {}", "do {} while (a);",
    "a ??= b;", "a &&= b;", "a ||= b;", "a ?? b;", "a && b;", "a || b;",
    "a?.b;", "a?.[b];", "a?.();", "[a = 1] = b;", "({ a = 1 } = b);", "var { a = 1 } = b;",
    "if (a) {}", "a ? b : c;", "try {} catch {}", "switch (a) { case 1: default: }",
  } {
    long := "function f() { " + repeat(construct, 20) + " }"
    rows = append(rows,
      row{"complexity", "function f() { " + repeat(construct, 19) + " }", nil},
      row{"complexity", long, []string{long}})
  }
  parameters := "function f(" + repeat("a = 1, ", 20) + ") {}"
  arrow := "() => a" + repeat(" && a", 20)
  names := "function f() { " + repeat("({ [a && b]() {} });", 20) + " }"
  decorated := "function f() { class A { " + repeat("@(a && b) c() {} @(a && b) d; ", 10) + "} }"
  deep := repeat("if (a) { ", 4) + "if (b) {}" + repeat(" }", 4)
  // The loop and the default in its head are a path each.
  heads := "function f() { " + repeat("for ([a = 1] of b) {}", 10) + " }"
  lines, statements := repeat("\n", 50), repeat("a;", 11)
  nested := "function f() { if (a) {" + statements[2:] + "} }"
  rows = append(rows,
    row{"complexity", parameters, []string{parameters}},
    row{"complexity", "const f = " + arrow + ";", []string{arrow}},
    row{"complexity", "function f() { " + repeat("() => a && b;", 20) + " class A { static { " + repeat("a && b;", 19) + " } c = a && b; } }", nil},
    row{"complexity", "function f() { class A { static { " + repeat("a && b;", 20) + " } } }", []string{"static { " + repeat("a && b;", 20) + " }"}},
    row{"complexity", "class A { b = a" + repeat(" && a", 20) + "; c = a" + repeat(" && a", 19) + "; d; }", []string{"a" + repeat(" && a", 20)}},
    row{"complexity", heads, []string{heads}},
    row{"complexity", strings.Replace(heads, "a = 1", "a", 1), nil},
    row{"complexity", names, []string{names}},
    row{"complexity", decorated, []string{decorated}},
    row{"max-depth", "class A { constructor() { " + deep + " } get b() { " + deep + " } set b(c) { " + deep + " } }", []string{"if (b) {}", "if (b) {}", "if (b) {}"}},
    row{"max-depth", deep + " class A { static { " + deep + " } }", []string{"if (b) {}", "if (b) {}"}},
    row{"max-depth", "if (a) { if (b) { class A { static { if (c) { if (d) { if (e) {} } } } } } }", nil},
    row{"max-depth", "if (a) { if (b) { f(() => { if (c) { if (d) { if (e) {} } } }); } }", nil},
    row{"max-lines-per-function", "class A { constructor() {" + lines + "} get b() {" + lines + "} set b(c) {" + lines + "} }",
      []string{"constructor() {" + lines + "}", "get b() {" + lines + "}", "set b(c) {" + lines + "}"}},
    row{"max-lines-per-function", "class A { constructor() {" + lines[1:] + "} } (function () {" + lines + "})(); (() => {" + lines + "})();", nil},
    row{"max-lines-per-function", "f(() => {" + lines + "});", []string{"() => {" + lines + "}"}},
    row{"max-lines-per-function", "const f = () => [" + lines + "];" + lines + "const g = () => [" + lines[1:] + "];", []string{"() => [" + lines + "]"}},
    row{"max-lines-per-function", lines + "function f(" + lines[1:] + "a) {}\nfunction g(" + lines + "a) {}", []string{"function g(" + lines + "a) {}"}},
    row{"max-statements", "class A { constructor() {" + statements + "} get b() {" + statements + "} set b(c) {" + statements + "} }",
      []string{"constructor() {" + statements + "}", "get b() {" + statements + "}", "set b(c) {" + statements + "}"}},
    row{"max-statements", "class A { constructor() {" + statements[2:] + "} }", nil},
    row{"max-statements", nested, []string{nested}},
    row{"max-statements", "function f() { if (a) {" + statements[6:] + "} class A { static {" + statements + "} } }", nil})

  for _, row := range rows {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    file := parseTS(t, row.source)
    if strings.HasPrefix(row.source, "<") {
      file = parseTSXFile(t, "/virtual/test.tsx", row.source)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{file}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }

  // The words that tell two forms of one rule apart.
  paths := repeat("a && b;", 20)
  for _, row := range []row{
    {"complexity", "function f() { " + paths + " } class A { static { " + paths + " } b = a" + repeat(" && a", 20) + "; }",
      []string{"Function has a complexity of 21.", "Class static block has a complexity of 21.", "Class field initializer has a complexity of 21."}},
    {"prefer-destructuring", "const a = b.a; const c = b[0]; a = b.a; d.e = b[1]; const f = b[3]; const g = b[4];",
      []string{"`const { a } = obj`", "`const [c] = arr`", "`({ a } = obj)`", "`[, d.e] = arr`", "`const [, , , f] = arr`", "Use array destructuring."}},
  } {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    findings := engine.Run([]*shimast.SourceFile{parseTS(t, row.source)}, nil)
    if len(findings) != len(row.want) {
      t.Errorf("%s on %q: %d findings, want %d", row.rule, row.source, len(findings), len(row.want))
      continue
    }
    for i, finding := range findings {
      if !strings.Contains(finding.Message, row.want[i]) {
        t.Errorf("%s says %q, want %q", row.rule, finding.Message, row.want[i])
      }
    }
  }
}
