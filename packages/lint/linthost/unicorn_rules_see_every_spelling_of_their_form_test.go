package linthost

import "testing"

// TestUnicornRulesSeeEverySpellingOfTheirForm verifies ten unicorn rules report
// each spelling of the form that they document, not only the first one (#2939).
//
// A class with `{ }`, a template with a space at its end, two `push` calls in a
// `case` and `module.exports` passed, and so did a comment whose second marker
// has no condition.
//
//  1. Give each rule the spellings that it missed.
//  2. Give it the nearest forms that are none.
//  3. Compare the reported text of each source, in order.
//  4. Fix a comparison whose two operands stand in parentheses, which stay.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TypeScript, and its findings and one applied fix are compared.
// @evidence contracts/testing.md#independent-expectations The documentation of each eslint-plugin-unicorn rule decides every authored row.
// @evidence contracts/testing.md#distinguishing-cases A comment, an escaped space, another class, another clause and a declared name separate each reported form from the one beside it.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornRulesSeeEverySpellingOfTheirForm(t *testing.T) {
  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {"unicorn/empty-brace-spaces", "class A { } f(class B extends C {\n}); const d = { };", []string{"{ }", "{\n}", "{ }"}},
    {"unicorn/empty-brace-spaces", "class A {} class B { /* c */ } class D { e = 1; } interface F { }", nil},
    {"unicorn/expiring-todo-comments", "// TODO [2027-01-01]: a, TODO: b\n/* FIXME a\n * TODO [2027-01-01] b */\nf();", []string{"// TODO [2027-01-01]: a, TODO: b", "/* FIXME a\n * TODO [2027-01-01] b */"}},
    {"unicorn/expiring-todo-comments", "// TODO [2027-01-01] a FIXME [npm:b@>=2] c\nf();", nil},
    {"unicorn/no-console-spaces", "console.log(`a ${b} `, ` ${c}`, 'd ', e);", []string{"`a ${b} `", "` ${c}`", "'d '"}},
    {"unicorn/no-console-spaces", "console.log('a\\x20', `${b}`, `c${d}`, `${e} `);", nil},
    {"unicorn/prefer-event-target", "import { EventEmitter } from 'node:events'; new EventEmitter(); class A extends EventEmitter {} f(class extends EventEmitter {});", []string{"new EventEmitter()", "EventEmitter", "EventEmitter"}},
    {"unicorn/prefer-event-target", "class A extends B {} class C {} { class EventEmitter {} class D extends EventEmitter {} }", nil},
    {"unicorn/prefer-single-call", "switch (a) { case 1: b.push(1); b.push(2); break; default: b.push(3); b.push(4); } namespace N { c.push(1); c.push(2); }", []string{"b.push(2);", "b.push(4);", "c.push(2);"}},
    {"unicorn/prefer-single-call", "switch (a) { case 1: b.push(1); case 2: b.push(2); }", nil},
    {"unicorn/prefer-module", "module.exports = a; exports.b = c; if (module.hot) {}", []string{"module", "exports", "module"}},
    {"unicorn/prefer-module", "const module = a; module.b; c.module; f({ exports: 1 }); function g(exports) { exports.b = 1; }", nil},
    {"unicorn/new-for-builtins", "Intl.Collator(); globalThis.Map(); BigInt64Array(1); SuppressedError(a, b); new globalThis.String('a'); Temporal.Now(); new WebAssembly(); WebAssembly.Module(a);", []string{"Intl.Collator()", "globalThis.Map()", "BigInt64Array(1)", "SuppressedError(a, b)", "new globalThis.String('a')", "Temporal.Now()", "new WebAssembly()", "WebAssembly.Module(a)"}},
    {"unicorn/new-for-builtins", "new Intl.Collator(); a.Map(); Temporal.Now.instant(); WebAssembly.instantiate(a); { const Intl = b; Intl.Collator(); }", nil},
    {"unicorn/explicit-length-check", "a = b && c.length; Boolean(d.length); Boolean(e.length || g.size);", []string{"c.length", "Boolean(d.length)", "e.length", "g.size"}},
    {"unicorn/explicit-length-check", "a = b || c.length; f(d.length); { const Boolean = f; Boolean(e.length); }", nil},
    {"unicorn/no-typeof-undefined", "if ((typeof a.b) === ('undefined') || typeof a.b === (`undefined`)) {}", []string{"typeof"}},
  })
  assertFixSnapshot(t, "unicorn/no-typeof-undefined", "f((typeof a.b) === (\"undefined\"));\n", "f((a.b) === (undefined));\n")
}
