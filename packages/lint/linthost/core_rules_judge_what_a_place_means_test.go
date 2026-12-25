package linthost

import "testing"

// TestCoreRulesJudgeWhatAPlaceMeans verifies plain ESLint rules ask what the
// place of a construct means and find the construct in every spelling.
//
// A computed method name reads the `this` around the method, a loop that yields
// ends when its caller stops, and parentheses or a comment change no label. Rules
// that looked at the text alone reported the first two and missed the last.
//
//  1. Run each rule on the forms it must accept.
//  2. Run it on their nearest twins and require the exact text of every finding.
//  3. Remove a useless escape where the spelling is free, and only report it in a
//     directive.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings and edits.
// @evidence contracts/testing.md#independent-expectations ECMAScript evaluation order, tokens and directives decide each authored row, as ESLint documents its rules.
// @evidence contracts/testing.md#distinguishing-cases Every accepted form stands beside the nearest form that must be reported, and every edit beside a report without one.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestCoreRulesJudgeWhatAPlaceMeans(t *testing.T) {
  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {"prefer-arrow-callback", "f(function () { return { [this.key]() {} }; }); f(function () { return { get [arguments[0]]() { return 1; } }; }); f(function () { return class { [new.target]() {} }; }); f(function () { return class { @a(this) b() {} }; });", nil},
    {"prefer-arrow-callback", "f(function () { return { a() { this.key; } }; }); f(function () { return { [k]() { arguments; } }; });", []string{"function () { return { a() { this.key; } }; }", "function () { return { [k]() { arguments; } }; }"}},
    {"prefer-arrow-callback", "f(function () { return { [this.key]() {} }; }.bind(this));", []string{"function () { return { [this.key]() {} }; }"}},
    {"prefer-arrow-callback", "f(function g() { return { [g]() {} }; }); f(function g() { return { a() { g(); } }; });", nil},
    {"prefer-arrow-callback", "f(function () { f(function () { f(function () { this.a; }); }); });", []string{"function () { f(function () { f(function () { this.a; }); }); }", "function () { f(function () { this.a; }); }"}},

    {"no-constant-condition", "function* g() { do { yield a; } while (true); while (1) { if (b) yield a; } for (; true; ) { yield* a; } for (; 1; yield a) {} while ((yield a, 1)) {} }", nil},
    {"no-constant-condition", "function* g() { for (yield a; 1; ) {} while (2) { f(function* () { yield a; }); } if (3) { yield a; } while (4) { while (5) { yield a; } while (6) {} } }", []string{"1", "2", "3", "6"}},
    {"no-constant-condition", "if (Boolean(1)) {} if (Boolean()) {} if (!Boolean([a])) {} if (Boolean('a') === true) {}", []string{"Boolean(1)", "Boolean()", "!Boolean([a])", "Boolean('a') === true"}},
    {"no-constant-condition", "if (Boolean(a)) {} if (Boolean(...[])) {} if (Boolean?.(1)) {} if (Number(1)) {} if (a.Boolean(1)) {} function f(Boolean) { if (Boolean(1)) {} }", nil},

    {"max-params", "function f(this: void, a, b, c) {} type F = (this: void, a: A, b: B, c: C) => void; type G = (a: A, b: B, c: C) => void;", nil},
    {"max-params", "function f(this: A, a, b, c) {} function g(this: void, a, b, c, d) {} function h(self: void, a, b, c) {} type F = (a: A, b: B, c: C, d: D) => void;", []string{"function f(this: A, a, b, c) {}", "function g(this: void, a, b, c, d) {}", "function h(self: void, a, b, c) {}", "(a: A, b: B, c: C, d: D) => void"}},

    {"no-script-url", "a`javascript:b`; String.raw`javascript:`;", nil},
    {"no-script-url", "f(`javascript:b`); a`${'javascript:c'}`; f('JavaScript:d');", []string{"`javascript:b`", "'javascript:c'", "'JavaScript:d'"}},

    {"no-useless-catch", "try { a(); } catch (e) { throw (e); }", []string{"catch (e) { throw (e); }"}},
    {"no-useless-catch", "try { a(); } catch (e) { throw (b); }", nil},
    {"no-compare-neg-zero", "a === -(0); -((0)) < a;", []string{"a === -(0)", "-((0)) < a"}},
    {"no-compare-neg-zero", "a === -(1); a === (0); a === -b;", nil},

    {"no-duplicate-case", "switch (a) { case b.c: case b /* d */ .c: case (b.c): case b\n.c: }", []string{"case b /* d */ .c:", "case (b.c):", "case b\n.c:"}},
    {"no-duplicate-case", "switch (a) { case 1: case (1): case f(1, 2): case f(1,2): case `a${b}`: case `a${b}`: }", []string{"case (1):", "case f(1,2):", "case `a${b}`:"}},
    {"no-duplicate-case", "switch (a) { case 1: case '1': case \"1\": case `1`: case 1n: case b.c: case b.d: case b?.c: case 'a b': case 'a  b': case `${b} //c`: case `${b} //d`: case /a b/: case /a  b/: }", nil},
  })

  assertFixSnapshot(t, "no-useless-escape", "f();\n\"use \\strict\";\n", "f();\n\"use strict\";\n")
  assertFixSnapshot(t, "no-useless-escape", "(\"use \\strict\");\n", "(\"use strict\");\n")
  assertReportOnlySnapshot(t, "no-useless-escape", "\"use \\strict\";\nf();\n")
  assertReportOnlySnapshot(t, "no-useless-escape", "function f() {\n  \"use client\";\n  \"use \\strict\";\n}\n")
}
