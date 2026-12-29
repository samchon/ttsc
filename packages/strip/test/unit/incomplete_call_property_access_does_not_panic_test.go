package strip_test

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestIncompleteCallPropertyAccessDoesNotPanic verifies that matching call
// patterns against an incomplete property access with a missing member name
// preserves the statement instead of panicking.
//
// The single-pattern fast path guards a nil property name, while the
// multi-pattern path used by the default strip configuration previously
// dereferenced name.Text() unconditionally.
//
//  1. Build a call expression whose callee is a property access with a nil name.
//  2. Match it under both the default multi-pattern config and a single exact
//     pattern config.
//  3. Require both matchers to return false without panicking.
//
// @evidence contracts/testing.md#behavioral-verification Calls shouldStripStatement through both multi-pattern and single-pattern policies on an incomplete PropertyAccessExpression with nil Name.
// @evidence contracts/testing.md#independent-expectations An incomplete property access names no configured call, so the statement must remain untouched and must never panic.
// @evidence contracts/testing.md#distinguishing-cases Multi-pattern default rules contrast with single-exact-pattern rules and a nested incomplete property access so both matching loops exercise their missing-name guard.
// @evidence contracts/testing.md#execution-ownership In-process Go unit over factory-constructed AST nodes with no Program, files or subprocesses.
func TestIncompleteCallPropertyAccessDoesNotPanic(t *testing.T) {
  factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
  direct := factory.NewPropertyAccessExpression(factory.NewIdentifier("console"), nil, nil, shimast.NodeFlagsNone)
  nested := factory.NewPropertyAccessExpression(direct, nil, factory.NewIdentifier("log"), shimast.NodeFlagsNone)

  defaults, err := stripParseStrip(nil)
  if err != nil {
    t.Fatal(err)
  }
  single, err := stripParseStrip(map[string]any{"calls": []any{"console.log"}, "statements": []any{}})
  if err != nil {
    t.Fatal(err)
  }

  for _, callee := range []*shimast.Node{direct, nested} {
    call := factory.NewCallExpression(callee, nil, nil, factory.NewNodeList(nil), shimast.NodeFlagsNone)
    stmt := factory.NewExpressionStatement(call)
    if stripShouldStripStatement(stmt, defaults) {
      t.Fatal("default multi-pattern policy stripped an incomplete property access")
    }
    if stripShouldStripStatement(stmt, single) {
      t.Fatal("single-pattern policy stripped an incomplete property access")
    }
  }
}
