// unicorn/require-array-join-separator: `Array#join()` defaults its separator
// to a comma when called with no arguments. Authors rarely mean to rely on that,
// so the rule asks every call to spell out the separator.
//
// AST-only: report `list.join()`, and `Array.prototype.join.call(list)` or
// `[].join.call(list)`, whose separator is the argument after the list. Any
// explicit argument, the empty string included, passes.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/require-array-join-separator.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornRequireArrayJoinSeparator struct{}

func (unicornRequireArrayJoinSeparator) Name() string {
  return "unicorn/require-array-join-separator"
}
func (unicornRequireArrayJoinSeparator) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornRequireArrayJoinSeparator) Check(ctx *Context, node *shimast.Node) {
  callee := node.Expression()
  if callee.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  arguments := node.Arguments()
  switch identifierText(callee.Name()) {
  case "join":
    if len(arguments) != 0 {
      return
    }
  case "call":
    if len(arguments) != 1 || arguments[0].Kind == shimast.KindSpreadElement || !unicornBorrowsJoin(ctx, callee.Expression()) {
      return
    }
  default:
    return
  }
  ctx.Report(node, "Pass an explicit separator argument to `Array#join()`.")
}

// unicornBorrowsJoin reports whether method is `Array.prototype.join` or the
// `join` of an empty array literal.
func unicornBorrowsJoin(ctx *Context, method *shimast.Node) bool {
  method = stripParens(method)
  if method.Kind != shimast.KindPropertyAccessExpression || identifierText(method.Name()) != "join" {
    return false
  }
  owner := stripParens(method.Expression())
  return owner.Kind == shimast.KindArrayLiteralExpression && len(owner.Elements()) == 0 ||
    readsGlobalMember(ctx, owner, "Array", "prototype")
}

func init() {
  Register(unicornRequireArrayJoinSeparator{})
}
