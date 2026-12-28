// unicorn/prefer-prototype-methods: `[].slice`, `[].push`,
// `{}.hasOwnProperty` and similar empty-literal property accesses are
// shorthand for grabbing a prototype method without typing
// `Array.prototype.slice` / `Object.prototype.hasOwnProperty`. The
// shorthand allocates a throwaway literal at every call, hides the
// intent of borrowing a prototype method, and is slower than the
// direct prototype lookup.
//
// AST-only: visit each `PropertyAccessExpression`, then match the
// receiver against either an empty `ArrayLiteralExpression` (no
// elements) or an empty `ObjectLiteralExpression` (no properties).
// The property name is intentionally not restricted — any borrowed
// method should switch to the explicit `<Constructor>.prototype.<m>`
// form. `[].concat(a, b)` calls the method on the literal itself and
// borrows nothing.
//
// The global object inherits from `Object.prototype`, so a bare
// `hasOwnProperty.call(a, b)` borrows as well. Such a name is reported where
// `call`, `apply`, `bind` or `Reflect.apply` runs it on another value.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-prototype-methods.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferPrototypeMethods struct{}

func (unicornPreferPrototypeMethods) Name() string { return "unicorn/prefer-prototype-methods" }
func (unicornPreferPrototypeMethods) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPropertyAccessExpression, shimast.KindCallExpression}
}
func (unicornPreferPrototypeMethods) Check(ctx *Context, node *shimast.Node) {
  if node.Kind == shimast.KindCallExpression {
    if method := unicornLentMethod(ctx, node); method != nil &&
      readsGlobal(ctx, method, "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "toString", "valueOf") != "" {
      ctx.Report(method, "Use `Object.prototype.<method>` instead of borrowing via the global object.")
    }
    return
  }
  access := node.AsPropertyAccessExpression()
  if access == nil || access.Expression == nil {
    return
  }
  receiver := stripParens(access.Expression)
  if receiver == nil {
    return
  }
  switch receiver.Kind {
  case shimast.KindArrayLiteralExpression:
    arr := receiver.AsArrayLiteralExpression()
    if arr == nil || arr.Elements == nil || len(arr.Elements.Nodes) != 0 {
      return
    }
  case shimast.KindObjectLiteralExpression:
    obj := receiver.AsObjectLiteralExpression()
    if obj == nil || obj.Properties == nil || len(obj.Properties.Nodes) != 0 {
      return
    }
  default:
    return
  }
  if isCalleeOfCall(node) || receiver.Kind == shimast.KindArrayLiteralExpression && identifierText(access.Name()) == "length" {
    return
  }
  ctx.Report(node, "Use `Array.prototype.<method>` / `Object.prototype.<method>` instead of borrowing via an empty literal.")
}

// unicornLentMethod returns the function that call runs on another value by
// `call`, `apply`, `bind` or `Reflect.apply`, or nil for any other call.
func unicornLentMethod(ctx *Context, call *shimast.Node) *shimast.Node {
  callee := stripParens(call.Expression())
  receiver, method, ok := propertyAccessParts(callee)
  if !ok || hasQuestionDot(call) || hasQuestionDot(callee) {
    return nil
  }
  switch method {
  case "apply", "bind", "call":
  default:
    return nil
  }
  if method == "apply" && readsGlobal(ctx, receiver, "Reflect") != "" {
    if len(call.Arguments()) == 0 {
      return nil
    }
    return stripParens(call.Arguments()[0])
  }
  return stripParens(receiver)
}

func init() {
  Register(unicornPreferPrototypeMethods{})
}
