package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestCoreRulesFindEveryNameKeyAndPair verifies the core rules that look for a
// declared name, an object key, a `this` or two statements side by side.
//
// Each once looked in the places that are written most often. Destructured
// names, computed members and statements outside a block went unseen, and types
// and patterns were taken for values.
//
//  1. Run each rule on every place that holds what it looks for.
//  2. Run it on the nearest places that do not.
//  3. Require the exact text of every finding, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings.
// @evidence contracts/testing.md#independent-expectations The ESLint sources of v9.39.1, ECMAScript evaluation order and the documented differences decide each authored row.
// @evidence contracts/testing.md#distinguishing-cases Every silent form stands beside the nearest form that must be reported.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestCoreRulesFindEveryNameKeyAndPair(t *testing.T) {
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    // Declared names.
    {"camelcase", "const { bad_a, b, c: [bad_c = 1], ...bad_d } = e;", []string{"bad_a", "bad_c", "bad_d"}},
    {"camelcase", "f(function bad_a({ bad_b }) {}, class bad_c {}, (bad_d) => 1);", []string{"bad_a", "bad_b", "bad_c", "bad_d"}},
    {"camelcase", "try {} catch (bad_a) {} for (const bad_b of c) {}", []string{"bad_a", "bad_b"}},
    {"camelcase", "import bad_a, { bad_b, c as bad_c, bad_d as d } from 'm'; import * as bad_e from 'm'; import bad_f = require('m');", []string{"bad_a", "bad_b", "bad_c", "bad_e", "bad_f"}},
    {"camelcase", "class A { bad_a = 1; #bad_b() {} get bad_c() { return 1; } set bad_c(v) {} ['bad_d'] = 1; 'bad_e' = 1; constructor(private bad_f) {} }", []string{"bad_a", "#bad_b", "bad_c", "bad_c", "bad_f"}},
    {"camelcase", "abstract class A { abstract bad_a(bad_b): void; bad_c(): void; bad_c(d?) {} }", []string{"bad_a", "bad_c"}},
    {"camelcase", "type T = { [bad_a: string]: 1; bad_b(bad_c: 1): void }; type F = (bad_d: 1) => void; declare function bad_e(bad_f: 1): void;", nil},
    {"camelcase", "({ bad_a: 1, bad_b() {}, get bad_c() { return 1; } }); a.bad_d = 1; bad_e; bad_f: for (;;) {}", nil},
    {"camelcase", "const _a = 1, a__ = 1, __aB__ = 1, MAX_VALUE = 1, $A_B = 1, \u00c9_X = 1, \u540d_\u524d = 1, __ = 1;", nil},
    {"camelcase", "const _a_b = 1, MAX_value = 1, a_1 = 1, \u00e9_X = 1;", []string{"_a_b", "MAX_value", "a_1", "\u00e9_X"}},

    {"id-length", "const { a, bc: [d], ef, ...g } = h;", []string{"a", "d", "g"}},
    {"id-length", "try {} catch (e) {} ff(function a(b) {}, class c {});", []string{"e", "a", "b", "c"}},
    {"id-length", "import a, { b, c as d, ef as g } from 'm'; import * as h from 'm';", []string{"a", "d", "g", "h"}},
    {"id-length", "class Ab { c = 1; #d = 1; ef() {} #gh() {} }", []string{"c", "#d"}},
    {"id-length", "type Ab = { [k: string]: 1; m(p: 1): void }; declare function f(a: 1): void; ({ a: 1 });", nil},
    {"id-length", "const e\u0301 = 1, ab\u0301 = 1, \u540d = 1;", []string{"e\u0301", "\u540d"}},

    // Object keys and imported names.
    {"sort-keys", "f({ a: 1, '': 2, b: 3 }, { '': 1, a: 2 });", []string{"'': 2"}},
    {"sort-keys", "f({ b: 1, [('a')]: 2 }, { b: 1, [`a`]: 2 }, { b: 1, [0]: 2 });", []string{"[('a')]: 2", "[`a`]: 2", "[0]: 2"}},
    {"sort-keys", "f({ [null]: 1, b: 2 }, { [true]: 1, b: 2 }, { [false]: 1, b: 2 });", []string{"b: 2", "b: 2", "b: 2"}},
    {"sort-keys", "f({ b: 1, [k]: 2, a: 3 }, { b: 1, ...c, a: 2 }, { b: 1, [k]: 2, c: 3 });", []string{"a: 3"}},
    {"sort-keys", "f({ b() {}, get a() { return 1; } }); f({ b, a });", []string{"get a() { return 1; }", "a"}},
    {"sort-keys", "({ b: x, a: y } = c); [{ b: x, a: y }] = c; for ({ b, a } of c) {}", nil},
    {"sort-keys", "({ b: x = { d: 1, c: 2 }, a: y } = e);", []string{"c: 2"}},
    {"sort-keys", "f({ \uffa1: 1, \U00010000: 2 }, { \U00010000: 1, \uffa1: 2 });", []string{"\U00010000: 2"}},
    {"sort-imports", "import { \uffa1, \U00010000 } from 'm'; import { \U00010000 as a, \uffa1 as b } from 'm';", []string{"\U00010000"}},

    // What `this` a member's name and decorators see.
    {"no-invalid-this", "class A { [this.a]() {} [this.b] = 1; get [this.c]() { return 1; } } ({ [this.d]() {} });", []string{"this", "this", "this", "this"}},
    {"no-invalid-this", "class A { @f(this) a() {} @f(this) b; c(@f(this) d) {} constructor(@f(this) e) {} }", []string{"this", "this", "this", "this"}},
    {"no-invalid-this", "function F() { class A { [this.a]() {} @g(this) b; c(@g(this) d) {} } }", nil},
    {"no-invalid-this", "function f() { class A { [this.a]() {} @g(this) b; c(@g(this) d) {} } }", []string{"this", "this", "this"}},
    {"no-invalid-this", "class A { a({ [this.b]: c }) {} d = { [this.e]: 1 }; f(g = this) {} }", nil},

    // Two assignments side by side.
    {"no-useless-assignment", "let x; x = 1; x = 2;", []string{"x = 1;"}},
    {"no-useless-assignment", "namespace A { let x; x = 1; x = 2; }", []string{"x = 1;"}},
    {"no-useless-assignment", "switch (a) { case 1: x = 1; x = 2; break; default: x = 3; x = 4; }", []string{"x = 1;", "x = 3;"}},
    {"no-useless-assignment", "function f(x) { x = 1; x = a.x; } function g(x) { x = 2; x = { x: 3 }; }", []string{"x = 1;", "x = 2;"}},
    {"no-useless-assignment", "function f(x) { x = 1; x = x.a; } function g(x) { x = 2; x = { x }; }", nil},
    {"no-useless-assignment", "function f() { let x; x = 1; x = g(); return () => a.x; }", []string{"x = 1;"}},
    {"no-useless-assignment", "function f() { let x; x = 1; x = g(); return () => x; } let y; y = 1; y = g();", nil},
    // Another variable of the name, or a key, is not the one that the pair writes.
    {"no-useless-assignment", "function f() { let x; x = 1; x = g(({ x: y }) => y); return x; }", []string{"x = 1;"}},
    {"no-useless-assignment", "function f() { let x; x = 1; x = g((x) => x); return x; }", []string{"x = 1;"}},
    {"no-useless-assignment", "let x; function f() { x = 1; x = g(); { let x; } }", nil},
    // Every instance runs the value of a field anew, the class a static one once.
    {"no-useless-assignment", "function f() { let x; class A { y = x; } x = 1; x = new A(); return x; }", nil},
    {"no-useless-assignment", "function f() { let x; class A { static y = x; static { x; } [x] = 1; } x = 1; x = new A(); return x; }", []string{"x = 1;"}},
    {"no-useless-assignment", "function f() { let x; x = 1; x = g() as typeof x; }", nil},
  } {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTS(t, row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
}
