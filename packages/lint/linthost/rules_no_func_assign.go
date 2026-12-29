// noFuncAssign rejects writes to bindings introduced by function declarations
// and named function expressions. It follows checker symbols instead of names,
// so hoisted references resolve correctly while parameter, catch, block, and
// sibling-scope shadows remain independent.
// https://eslint.org/docs/latest/rules/no-func-assign
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type noFuncAssign struct{}

func (noFuncAssign) Name() string           { return "no-func-assign" }
func (noFuncAssign) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (noFuncAssign) NeedsTypeChecker() bool { return true }
func (noFuncAssign) Check(ctx *Context, node *shimast.Node) {
  checkImmutableBindingAssign(ctx, []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
  }, "function")
}

func init() {
  Register(noFuncAssign{})
}
