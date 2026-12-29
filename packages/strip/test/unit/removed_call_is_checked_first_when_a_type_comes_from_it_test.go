package strip_test

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRemovedCallIsCheckedFirstWhenATypeComesFromIt verifies which arguments of
// a removed call make the driver check the file before the removal.
//
// The checker reads assignments, yields and `arguments` in a whole function body
// when it infers a type. It does that when it is first asked, so a declaration
// would differ between a checked and an unchecked build once the call is gone.
// Checking the file for every removed call would cost a full check for nothing.
//
//  1. Build one removable call around each kind of expression.
//  2. Filter a list that holds only this call, and count the requested checks.
//
// @evidence contracts/testing.md#behavioral-verification The driver's list filter removes each call and asks for the check exactly once or never.
// @evidence contracts/testing.md#independent-expectations TypeScript reads a variable's type from an assignment, which every assignment, increment and decrement operator is. Arithmetic, comparison, sign and negation assign nothing.
// @evidence contracts/testing.md#distinguishing-cases The first and the last assignment operator stand beside `+` and `===`. Prefix increment and decrement stand beside the sign and `!`, which are prefix operators too.
// @evidence contracts/testing.md#execution-ownership The case owns its syntax factory and runs in the Go test process without a Program.
func TestRemovedCallIsCheckedFirstWhenATypeComesFromIt(t *testing.T) {
  factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
  total := func() *shimast.Node { return factory.NewIdentifier("total") }
  binary := func(operator shimast.Kind) *shimast.Node {
    return factory.NewBinaryExpression(nil, total(), nil, factory.NewToken(operator), total())
  }
  prefix := func(operator shimast.Kind) *shimast.Node {
    return factory.NewPrefixUnaryExpression(operator, total())
  }
  for name, scenario := range map[string]struct {
    argument *shimast.Node
    checks   int
  }{
    "total":            {total(), 0},
    "total + total":    {binary(shimast.KindPlusToken), 0},
    "total === total":  {binary(shimast.KindEqualsEqualsEqualsToken), 0},
    "-total":           {prefix(shimast.KindMinusToken), 0},
    "!total":           {prefix(shimast.KindExclamationToken), 0},
    "arguments":        {factory.NewIdentifier("arguments"), 1},
    "total = total":    {binary(shimast.KindEqualsToken), 1},
    "total += total":   {binary(shimast.KindPlusEqualsToken), 1},
    "total ^= total":   {binary(shimast.KindCaretEqualsToken), 1},
    "++total":          {prefix(shimast.KindPlusPlusToken), 1},
    "--total":          {prefix(shimast.KindMinusMinusToken), 1},
    "total++":          {factory.NewPostfixUnaryExpression(total(), shimast.KindPlusPlusToken), 1},
    "-(total = total)": {factory.NewPrefixUnaryExpression(shimast.KindMinusToken, factory.NewParenthesizedExpression(binary(shimast.KindEqualsToken))), 1},
  } {
    policy, err := stripParseStrip(map[string]any{"calls": []any{"log"}})
    if err != nil {
      t.Fatal(err)
    }
    checks := 0
    policy.check = func() { checks++ }
    call := factory.NewCallExpression(factory.NewIdentifier("log"), nil, nil, factory.NewNodeList([]*shimast.Node{scenario.argument}), shimast.NodeFlagsNone)
    list := factory.NewNodeList([]*shimast.Node{factory.NewExpressionStatement(call)})
    stripFilterStatements(list, policy)
    if len(list.Nodes) != 0 || checks != scenario.checks {
      t.Errorf("log(%s): %d statements left and %d checks, want 0 and %d", name, len(list.Nodes), checks, scenario.checks)
    }
  }
}
