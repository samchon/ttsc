package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// callOfFunction returns the call that has function as its callee, as in
// `(function () {})()`, or nil. Only parentheses may stand between the two.
func callOfFunction(function *shimast.Node) *shimast.Node {
  callee := skipParents(function)
  if call := callee.Parent; call != nil && call.Kind == shimast.KindCallExpression && call.Expression() == callee {
    return call
  }
  return nil
}
