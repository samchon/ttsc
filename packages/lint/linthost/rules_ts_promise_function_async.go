// promiseFunctionAsync requires a function whose return type is the
// global `Promise<T>` to be declared with the `async` keyword.
// typescript-eslint:
// https://typescript-eslint.io/rules/promise-function-async/
//
// Type-aware. An `async` function wraps a synchronous `throw` into a
// rejected Promise so the caller's `await` / `.catch(...)` observes
// it; the non-async equivalent throws synchronously and bypasses every
// Promise-aware handler downstream. Marking the function `async` keeps
// the rejection channel consistent with the declared return type.
//
// Skipped:
//   - functions already declared `async` (the contract holds);
//   - abstract methods and overload signatures (no body to wrap — the
//     `async` keyword can only be applied to the implementation);
//   - functions that declare another return type, such as
//     `PromiseLike<T>`, `Promise<T> | T` or `Promise<T> | Promise<U>`,
//     which the compiler rejects on an `async` function;
//   - functions without a declared type that return no Promise.
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type promiseFunctionAsync struct{}

func (promiseFunctionAsync) Name() string { return "typescript/promise-function-async" }
func (promiseFunctionAsync) NeedsTypeChecker() bool {
  return true
}
func (promiseFunctionAsync) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindMethodDeclaration,
  }
}
func (promiseFunctionAsync) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  if hasAsyncModifier(node) {
    return
  }
  // Skip overload signatures and abstract methods — only the
  // implementation signature carries an executable body that the
  // `async` keyword could wrap.
  if node.Body() == nil {
    return
  }
  if hasModifier(node, shimast.KindAbstractKeyword) {
    return
  }
  sig := ctx.Checker.GetSignatureFromDeclaration(node)
  if sig == nil {
    return
  }
  returnType := ctx.Checker.GetReturnTypeOfSignature(sig)
  if returnType == nil {
    return
  }
  if !promiseFunctionAsyncApplies(ctx, returnType, node.Type() != nil) {
    return
  }
  startPos := keywordStart(ctx.File, node, "function")
  if startPos >= 0 {
    ctx.ReportRange(startPos, startPos+len("function"), "Function returning a Promise should be declared `async` so synchronous throws surface as a rejected Promise.")
    return
  }
  ctx.Report(node, "Function returning a Promise should be declared `async` so synchronous throws surface as a rejected Promise.")
}

// promiseFunctionAsyncApplies reports whether a function that returns t may
// become `async`. The compiler accepts no declared return type but the global
// `Promise` itself there, not even a union of two Promises. Without a
// declaration one Promise among the results is enough, because `async` wraps
// the others.
func promiseFunctionAsyncApplies(ctx *Context, t *shimchecker.Type, declared bool) bool {
  global := ctx.Checker.GetGlobalSymbol("Promise", shimast.SymbolFlagsType, nil)
  if global == nil {
    return false
  }
  global = ctx.Checker.GetMergedSymbol(global)
  isPromise := func(t *shimchecker.Type) bool {
    symbol := t.Symbol()
    return symbol != nil && ctx.Checker.GetMergedSymbol(symbol) == global
  }
  if declared {
    return isPromise(t)
  }
  return slices.ContainsFunc(promiseUnionParts(t), isPromise)
}

func init() {
  Register(promiseFunctionAsync{})
}
