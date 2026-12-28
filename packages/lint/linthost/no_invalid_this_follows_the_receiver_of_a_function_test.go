package linthost

import (
  "encoding/json"
  "testing"
)

// TestNoInvalidThisFollowsTheReceiverOfAFunction verifies that `this` in a
// function is accepted only where the code shows a receiver for it.
//
// The rule once accepted `this` in every function. A callback that a plain call
// runs then read a member of `undefined` without a finding.
//
//  1. Write one `this` into a function at each place that gives a receiver, and
//     at the nearest place that gives none.
//  2. Require one finding for the second kind and none for the first.
//  3. Turn `capIsConstructor` off and require that a capital decides nothing.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the registered rule on parsed source, and only the number of findings is compared.
// @evidence contracts/testing.md#independent-expectations The rows come from the valid and invalid cases that ESLint and typescript-eslint document for this rule: a module gives a plain call no receiver, and each built-in method takes one in the argument that ECMAScript names.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows differ in one capital, argument, wrapper or comment that gives the receiver or takes it away.
// @evidence contracts/testing.md#execution-ownership Every row parses one short text in the lint Go process without a Program.
func TestNoInvalidThisFollowsTheReceiverOfAFunction(t *testing.T) {
  type row struct {
    source  string
    reports bool
  }
  assert := func(options string, rows []row) {
    for _, row := range rows {
      want := 0
      if row.reports {
        want = 1
      }
      if _, _, findings := runRuleFindingsSnapshot(t, "no-invalid-this", row.source, json.RawMessage(options)); len(findings) != want {
        t.Errorf("no-invalid-this %s has %d findings on %q, want %d", options, len(findings), row.source, want)
      }
    }
  }

  assert("", []row{
    // The function itself.
    {"function f() { this.a; }", true},
    {"function F() { this.a; }", false},
    {"export default function () { this.a; }", true},
    {"function f(this: A) { this.a; }", false},
    {"function f(this: A) { () => this.a; }", false},
    {"function f(this: A) { function g() { this.a; } }", true},
    {"function f(a = this) {}", true},
    {"/** @this A */ function f() { this.a; }", false},
    {"/** @type A */ function f() { this.a; }", true},
    {"/** @this A */ export function f() { this.a; }", false},

    // Members.
    {"({ a() { this.b; } });", false},
    {"({ a: function () { this.b; } });", false},
    {"({ a: [function () { this.b; }] });", true},
    {"class A { a = function () { this.b; }; }", false},
    {"class A { a = [function () { this.b; }]; }", true},
    {"class A { a() { return function () { this.b; }; } }", true},

    // Where an expression goes.
    {"a = function () { this.b; };", true},
    {"A = function () { this.b; };", false},
    {"A = function f() { this.b; };", true},
    {"a.b = function () { this.c; };", false},
    {"a['b'] = function f() { this.c; };", false},
    {"(a.b as C) = function () { this.c; };", false},
    {"a.b = c || function () { this.d; };", false},
    {"a.b = c ? d : (function () { this.e; } as F);", false},
    {"a.b = (c, function () { this.d; });", true},
    {"let a = function () { this.b; };", true},
    {"let A = function () { this.b; };", false},
    {"let A = function f() { this.b; };", true},
    {"let [A = function () { this.b; }] = c;", false},
    {"let { a = function () { this.b; } } = c;", true},
    {"({ A = function () { this.b; } } = c);", false},

    // The result of a function that is called at once.
    {"a.b = (function () { return function () { this.c; }; })();", false},
    {"a.b = (() => function () { this.c; })();", false},
    {"a.b = () => function () { this.c; };", true},
    {"(function () { this.a; })();", true},

    // Built-in functions that pass a receiver.
    {"(function () { this.a; }).call(b);", false},
    {"(function () { this.a; }).call();", true},
    {"(function () { this.a; }).call(null);", true},
    {"(function () { this.a; }).apply(void 0);", true},
    {"(function () { this.a; }).bind(undefined as any);", true},
    {"(function () { this.a; })?.['bind'](b);", false},
    {"(function () { this.a; }).toString(b);", true},
    {"(function () { this.a; }).call;", true},
    {"Reflect.apply(function () { this.a; }, b, []);", false},
    {"Reflect.apply(function () { this.a; }, null, []);", true},
    {"Array.from(a, function () { this.b; }, c);", false},
    {"Int8Array.from(a, function () { this.b; });", true},
    {"Array.fromAsync(a, function () { this.b; }, c);", false},
    {"a.forEach(function () { this.b; }, c);", false},
    {"a.forEach(function () { this.b; });", true},
    {"a.forEach(function () { this.b; }, undefined);", true},
    {"a.each(function () { this.b; }, c);", true},
    {"JSON.parse(a, function () { this.b; });", false},
    {"JSON.stringify(function () { this.b; });", true},
    {"let JSON; JSON.parse(a, function () { this.b; });", true},

    // Comments before an expression.
    {"f(/* @this A */ function () { this.b; });", false},
    {"/** @this A */ f(function () { this.b; });", true},
    {"/** @this A */ let a = function () { this.b; };", false},
    {"/* @this A */ let a = function () { this.b; };", true},
    {"/** @this A */\n\nlet a = function () { this.b; };", true},
  })

  assert(`{"capIsConstructor":false}`, []row{
    {"function F() { this.a; }", true},
    {"let A = function () { this.b; };", true},
    {"a.b = function () { this.c; };", false},
  })
}
