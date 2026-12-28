// TypeScript-aware analog of typescript/only-throw-error for Promise
// rejection sites: `Promise.reject(value)` should hand callers an Error
// instance, not a primitive or other non-Error value. A non-Error
// rejection loses the structured stack trace and breaks downstream
// `instanceof Error` checks in `.catch(...)` / `try { await … } catch
// (err)` handlers. typescript-eslint:
// https://typescript-eslint.io/rules/prefer-promise-reject-errors/
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// preferPromiseRejectErrors reports `Promise.reject(arg)`, `p.reject(arg)`
// on a Promise-typed receiver, and `reject(arg)` calls to the second
// parameter of a `new Promise((_, reject) => …)` executor when `arg` is no
// Error, or is missing. `isNonErrorReason` decides that for `onlyThrowError`
// too.
type preferPromiseRejectErrors struct{}

func (preferPromiseRejectErrors) Name() string {
  return "typescript/prefer-promise-reject-errors"
}
func (preferPromiseRejectErrors) NeedsTypeChecker() bool {
  return true
}
func (preferPromiseRejectErrors) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (preferPromiseRejectErrors) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil {
    return
  }
  if !preferPromiseRejectErrorsIsRejectCall(ctx, call, node) {
    return
  }
  // Without an argument the reason is `undefined`. The type of a spread is that of
  // its elements, so `reject(...errors)` passes, as upstream.
  if arguments := node.Arguments(); len(arguments) == 0 || isNonErrorReason(ctx, arguments[0]) {
    ctx.Report(node, "Reject promises with an Error object instead of a non-Error value.")
  }
}

// preferPromiseRejectErrorsIsRejectCall returns true when `call` is one of
//   - `Promise.reject(arg)`
//   - `<promise-typed-receiver>.reject(arg)`
//   - a bare `reject(arg)` call to the second parameter name of an
//     enclosing `new Promise((_, reject) => …)` executor.
//
// `node` is the AST node form of `call`, used for the parent walk.
func preferPromiseRejectErrorsIsRejectCall(ctx *Context, call *shimast.CallExpression, node *shimast.Node) bool {
  receiver, method, ok := promisePropertyAccessParts(call.Expression)
  if ok && method == "reject" {
    if readsGlobal(ctx, receiver, "Promise") != "" {
      return true
    }
    if ctx.Checker != nil && receiver != nil {
      if t := ctx.Checker.GetTypeAtLocation(receiver); t != nil &&
        isPromiseTypedExpression(ctx.Checker, t) {
        return true
      }
    }
    return false
  }
  // Bare identifier call — check Promise executor binding.
  name := identifierText(call.Expression)
  if name == "" {
    return false
  }
  return preferPromiseRejectErrorsIsExecutorReject(ctx, node, stripParens(call.Expression), name)
}

// preferPromiseRejectErrorsIsExecutorReject walks parent function-like
// scopes from `node` and reports true when one of those scopes is the
// executor parameter of `new Promise(...)` and `callee` names the
// executor's second parameter. A nearer declaration of the same name
// shadows it.
func preferPromiseRejectErrorsIsExecutorReject(ctx *Context, node, callee *shimast.Node, name string) bool {
  symbol := ctx.Checker.GetSymbolAtLocation(callee)
  if symbol == nil {
    return false
  }
  declaration := shimast.SymbolValueDeclarationOf(symbol)
  for fn := nearestFunction(node); fn != nil; fn = nearestFunction(fn) {
    if !preferPromiseRejectErrorsIsPromiseExecutorFn(ctx, fn) {
      continue
    }
    params := fn.Parameters()
    if len(params) < 2 {
      continue
    }
    if parameterIdentifierName(params[1]) == name && params[1] == declaration {
      return true
    }
  }
  return false
}

// preferPromiseRejectErrorsIsPromiseExecutorFn reports whether `fn` is
// the first argument of an enclosing `new Promise(...)` expression. The
// walk strips parentheses the same way `isPromiseCallbackFunctionFor`
// does in rules_promise.go so `new Promise(((_, reject) => …))` still
// matches.
func preferPromiseRejectErrorsIsPromiseExecutorFn(ctx *Context, fn *shimast.Node) bool {
  if fn == nil || !isFunctionLikeKind(fn) {
    return false
  }
  cur := fn
  for parent := cur.Parent; parent != nil && parent.Kind == shimast.KindParenthesizedExpression; parent = parent.Parent {
    cur = parent
  }
  newExpr := cur.Parent
  if newExpr == nil || newExpr.Kind != shimast.KindNewExpression {
    return false
  }
  arguments := newExpr.Arguments()
  return len(arguments) != 0 && stripParens(arguments[0]) == fn && readsGlobal(ctx, newExpr.Expression(), "Promise") != ""
}

func init() {
  Register(preferPromiseRejectErrors{})
}
