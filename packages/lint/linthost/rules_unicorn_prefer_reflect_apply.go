// unicorn/prefer-reflect-apply: `Reflect.apply(fn, thisArg, args)` calls a
// function with a list of arguments in a single named operation and survives
// an own `apply` property of the function.
//
// AST-only. `fn.apply(thisArg, args)` is reported when `thisArg` is `null` or
// `this` and `args` is an array literal or `arguments`, since an object may
// have an `apply` of its own that takes something else. The long-hand
// `Function.prototype.apply.call(fn, thisArg, args)` is always the built-in, so
// any three arguments count.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-reflect-apply.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferReflectApply struct{}

func (unicornPreferReflectApply) Name() string { return "unicorn/prefer-reflect-apply" }
func (unicornPreferReflectApply) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferReflectApply) Check(ctx *Context, node *shimast.Node) {
  callee, ok := referenceMemberParts(stripParens(node.Expression()))
  if !ok || callee.staticKey == nil || callee.private || callee.optional {
    return
  }
  arguments := node.Arguments()
  for _, argument := range arguments {
    if argument.Kind == shimast.KindSpreadElement {
      return
    }
  }
  switch *callee.staticKey {
  case "apply":
    // `super.apply(…)` calls a method of the parent class, and `super` is no value
    // to hand over.
    if len(arguments) != 2 || stripParens(callee.object).Kind == shimast.KindSuperKeyword {
      return
    }
    receiver, list := stripParens(arguments[0]), stripParens(arguments[1])
    if receiver.Kind != shimast.KindNullKeyword && receiver.Kind != shimast.KindThisKeyword ||
      list.Kind != shimast.KindArrayLiteralExpression && identifierText(list) != "arguments" {
      return
    }
  case "call":
    borrowed, ok := referenceMemberParts(stripParens(callee.object))
    if !ok || borrowed.staticKey == nil || *borrowed.staticKey != "apply" || len(arguments) != 3 ||
      !readsGlobalMember(ctx, borrowed.object, "Function", "prototype") {
      return
    }
  default:
    return
  }
  ctx.Report(node, "Prefer `Reflect.apply(fn, thisArg, args)` over `Function#apply()`.")
}

func init() {
  Register(unicornPreferReflectApply{})
}
