package linthost

import "testing"

// TestUnicornArrayRulesLeaveOtherMethodsOfTheName verifies the unicorn rules
// about array methods tell an array's method from another one of its name by the
// spelling of the call (#2936).
//
// `_.filter(xs, f)[0]`, `query.filter({ id }).length > 0`, `query.sort({ age: 1 })`
// and `React.Children.map(xs, f).flat()` were to become array methods that their
// receivers do not have.
//
//  1. Give each rule the calls that an array can take.
//  2. Give it the same methods of a library, with an argument that is no
//     callback, with too many arguments and with an optional call.
//  3. Compare the reported text of each source, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TypeScript and returns its findings.
// @evidence contracts/testing.md#independent-expectations The signatures of the ECMAScript array methods decide which authored calls can be an array's.
// @evidence contracts/testing.md#distinguishing-cases Each silent call has a reported one that differs in the receiver, the arguments or the question mark alone.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornArrayRulesLeaveOtherMethodsOfTheName(t *testing.T) {
  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {"unicorn/prefer-array-some", "f(a.filter(b).length > 0, a.filter((c) => c).length !== 0, (a.filter)(b).length > 0);", []string{"a.filter(b).length > 0", "a.filter((c) => c).length !== 0", "(a.filter)(b).length > 0"}},
    {"unicorn/prefer-array-some", "f(_.filter(a, b).length > 0, $a.filter(b).length > 0, a.filter({ c: 1 }).length > 0, a.filter('c').length > 0, a.filter().length > 0, a.filter?.(b).length > 0);", nil},
    {"unicorn/prefer-array-find", "f(a.filter(b)[0], a.filter(b, c)[0]);", []string{"a.filter(b)[0]", "a.filter(b, c)[0]"}},
    {"unicorn/prefer-array-find", "f(_.filter(a, b)[0], a.filter('c')[0], a.filter(b, c, d)[0], a.filter?.(b)[0]); (a.filter(b)[0] as c) = 1;", nil},
    {"unicorn/prefer-array-flat-map", "f(a.map(b).flat(), a.map(b).flat(1));", []string{"a.map(b).flat()", "a.map(b).flat(1)"}},
    {"unicorn/prefer-array-flat-map", "f(React.Children.map(a, b).flat(), Children.map(a, b).flat(), a.map(b).flat?.(), a.map?.(b).flat());", nil},
    {"unicorn/prefer-includes", "f(a.indexOf(b) !== -1, a.indexOf(b, 1) >= 0);", []string{"a.indexOf(b) !== -1", "a.indexOf(b, 1) >= 0"}},
    {"unicorn/prefer-includes", "f(_.indexOf(a, b) !== -1, lodash.indexOf(a, b) === -1, a.indexOf(b, 1, c) !== -1);", nil},
    {"unicorn/no-array-sort", "f(a.sort(), a.sort(b), a.sort((c, d) => c - d));", []string{"a.sort()", "a.sort(b)", "a.sort((c, d) => c - d)"}},
    {"unicorn/no-array-sort", "f(a.sort({ c: 1 }), a.sort('c'), a.sort?.());", nil},
  })
}
