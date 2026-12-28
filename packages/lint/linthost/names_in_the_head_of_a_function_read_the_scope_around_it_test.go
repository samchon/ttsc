package linthost

import "testing"

// TestNamesInTheHeadOfAFunctionReadTheScopeAroundIt verifies that a name in a
// decorator, a computed member name or a default value is not taken for a
// parameter or a variable that this code cannot see.
//
// Every rule that asks which declaration a name reads gets the answer from the
// same scopes. They once held the whole method, so the import in `[a(b)](a) {}`
// was taken for the parameter.
//
//  1. Call an imported `assert` in each part of a function that declares the name
//     as well, and require the finding of `unicorn/consistent-assert` where the
//     import is read.
//  2. Require none where the parameter or the variable is.
//  3. Require of `no-shadow` that a function in a decorator hides no parameter of
//     the method.
//  4. Write to a name in a computed member name, and read one there in an effect,
//     and require that the variable around the class is written and captured.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the registered rules on parsed TypeScript, and the reported texts are compared.
// @evidence contracts/testing.md#independent-expectations ECMAScript evaluates decorators and computed names in the scope of the class, and default values outside the environment of the body. The scope manager of typescript-eslint and the name resolver of TypeScript-Go agree on every row.
// @evidence contracts/testing.md#distinguishing-cases Each head stands beside a default value or a body that does read the parameter of the same name.
// @evidence contracts/testing.md#execution-ownership Every row parses one short text in the lint Go process without a Program.
func TestNamesInTheHeadOfAFunctionReadTheScopeAroundIt(t *testing.T) {
  const rule = "unicorn/consistent-assert"
  const written, captured = "typescript/no-unnecessary-parameter-property-assignment", "react/exhaustive-deps"
  rows := []unicornRuleRow{
    {"no-shadow", "class A { m(a, @((a) => a) b) {} }", nil},
    {"no-shadow", "class A { m(a, b = (a) => a) {} }", []string{"a"}},
    {written, "class A { constructor(private a) { class B { [a = 1](a) {} } this.a = a; } }", nil},
    {written, "class A { constructor(private a) { class B { m(a) { a = 1; } } this.a = a; } }", []string{"this.a = a;"}},
    {captured, "function C(a) { useEffect(() => { class D { [a](a) {} } }, []); }", []string{"[]"}},
    {captured, "function C(a) { useEffect(() => { class D { m(a) { a; } } }, []); }", nil},
  }
  for _, row := range []struct {
    code  string
    reads bool
  }{
    {"class A { [assert(x)](assert) {} }", true},
    {"class A { [f(() => assert(x))](assert) {} }", true},
    {"class A { get [assert(x)]() { const assert = f; return assert; } }", true},
    {"({ [assert(x)](assert) {} });", true},
    {"class A { @f(assert(x)) m(assert) {} }", true},
    {"class A { m(@f(assert(x)) assert) {} }", true},
    {"class A { constructor(@f(() => assert(x)) assert) {} }", true},
    {"function g(a = assert(x)) { const assert = f; }", true},
    {"function g(a = () => assert(x)) { var assert = f; }", true},

    {"class A { m(assert, a = assert(x)) {} }", false},
    {"class A { m(assert) { class B { [assert(x)]() {} } } }", false},
    {"class A { m(assert) { class B { @f(assert(x)) m() {} } } }", false},
    {"class A { m({ [assert(x)]: a, assert }) {} }", false},
    {"function g(a = 1) { const assert = f; assert(x); }", false},
  } {
    var want []string
    if row.reads {
      want = []string{"assert"}
    }
    rows = append(rows, unicornRuleRow{rule, "import assert from 'node:assert'; " + row.code, want})
  }
  assertUnicornRuleRows(t, "main.ts", rows)
}
