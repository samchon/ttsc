package linthost

import "testing"

// TestCoreFixesChooseTheShortestEqualForm verifies the fixes of
// no-unneeded-ternary, no-useless-rename and object-shorthand write the shortest
// form that means the same.
//
// A comparison is a boolean already, so `!!(a > b)` asks the reader to undo the
// fix. A name in quotes is the same name, yet a local one cannot keep them. And
// a method is no constructor, so only the author can decide for it.
//
//  1. Fix ternaries whose condition is a boolean by its operator, and others.
//  2. Fix renames in imports, exports and both kinds of destructuring.
//  3. Fix a property that repeats its key, and leave one that means something else.
//  4. Require the method form as a suggestion, and a title that names a lost comment.
//
// @evidence contracts/testing.md#behavioral-verification The real fixer rewrites each source, and every complete output is compared.
// @evidence contracts/testing.md#independent-expectations The ECMAScript grammar and the meaning of each operator decide the output.
// @evidence contracts/testing.md#distinguishing-cases Comparisons stand beside values, quoted names beside plain ones, assignments beside object literals, and functions with a name or without.
// @evidence contracts/testing.md#execution-ownership The rules and the edit applier run on parsed text in the lint Go process.
func TestCoreFixesChooseTheShortestEqualForm(t *testing.T) {
  for _, row := range [][3]string{
    {"no-unneeded-ternary", "f(a > b ? true : false);", "f(a > b);"},
    {"no-unneeded-ternary", "f(!a ? true : false);", "f(!a);"},
    {"no-unneeded-ternary", "f('a' in b ? true : false);", "f('a' in b);"},
    {"no-unneeded-ternary", "f((a instanceof b) ? true : false);", "f((a instanceof b));"},
    {"no-unneeded-ternary", "f(a < b ? true : false, c > (d));", "f((a < b), c > (d));"},
    {"no-unneeded-ternary", "f(a > b ? false : true);", "f(!(a > b));"},
    {"no-unneeded-ternary", "f(a && b ? true : false);", "f(!!(a && b));"},
    {"no-unneeded-ternary", "f(-a ? true : false);", "f(!!-a);"},

    {"no-useless-rename", "import { 'a' as a } from 'm';", "import { a } from 'm';"},
    {"no-useless-rename", "export { a as 'a' };", "export { a };"},
    {"no-useless-rename", "export { 'a' as 'a' } from 'm';", "export { 'a' } from 'm';"},
    {"no-useless-rename", "const { 'a': a = 1 } = b;", "const { a = 1 } = b;"},
    {"no-useless-rename", "({ a: a } = b);", "({ a } = b);"},
    {"no-useless-rename", "({ a: a = 1 } = b);", "({ a = 1 } = b);"},
    {"no-useless-rename", "[{ 'a': a }] = b;", "[{ a }] = b;"},

    {"object-shorthand", "f({ a: a });", "f({ a });"},
    {"object-shorthand", "f({ 'a': a });", "f({ a });"},
    {"object-shorthand", "f({ a: (a) });", "f({ a });"},
  } {
    t.Run(row[0]+" "+row[1], func(t *testing.T) { assertFixSnapshot(t, row[0], row[1], row[2]) })
  }
  for _, row := range [][2]string{
    {"no-useless-rename", "f({ a: a }); ({ a: b, 'c': d } = e); import { 'a' as b } from 'm'; ({ a: b.a } = c); ({ [a]: a } = b);"},
    {"object-shorthand", "({ a: a } = b); f({ '__proto__': __proto__, ['a']: a, a: 'a', 1: a }); f({ a: function a() {}, __proto__: function () {}, b: () => 1 });"},
  } {
    t.Run(row[0], func(t *testing.T) { assertRuleSkipsSource(t, row[0], row[1]) })
  }
  for _, row := range [][3]string{
    {"f({ a: function (b) { return b; } });", "Use method shorthand.", "f({ a(b) { return b; } });"},
    {"f({ 'a b': function <T>(b: T) {} });", "Use method shorthand.", "f({ 'a b'<T>(b: T) {} });"},
    {"f({ [a]: async function* () {} });", "Use method shorthand.", "f({ async *[a]() {} });"},
    {"f({ a: (async function () {}) });", "Use method shorthand.", "f({ async a() {} });"},
    {"f({ a: /* b */ function () {} });", "Use method shorthand, discarding the comment before the function.", "f({ a() {} });"},
  } {
    t.Run(row[0], func(t *testing.T) { assertSuggestionSnapshot(t, "object-shorthand", row[0], row[1], row[2]) })
  }
}
