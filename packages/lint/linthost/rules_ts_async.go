// TypeScript async/error-flow rules: type-aware ports of the
// typescript-eslint recommended-type-checked rules that round out the
// async story alongside `typescript/await-thenable`,
// `typescript/no-floating-promises`, and `typescript/return-await`
// already in rules_promise.go.
//
// Implemented here:
//   - typescript/require-await
//     (type-aware; async function with no `await` that also returns no promise)
//   - typescript/use-unknown-in-catch-callback-variable
//     (type-aware; `.catch(err)` / `.then(_, err)` must annotate `unknown`)
//   - typescript/only-throw-error
//     (type-aware; `throw` of a value that is no `Error`)
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// requireAwait reports `async` function bodies that contain no `await`
// expression. The function still pays the microtask cost and signals
// async semantics to callers; the missing `await` is almost always a
// refactor artifact. typescript-eslint:
// https://typescript-eslint.io/rules/require-await/
//
// The walker stops at nested function-like boundaries so an
// `await` inside an inner non-async closure does not count toward the
// outer function. An async generator is exempt when it yields a promise or
// delegates to an async iterable, and an empty function always is.
type requireAwait struct{}

func (requireAwait) Name() string { return "typescript/require-await" }

// NeedsTypeChecker: upstream states the rule as "async functions which do not
// return promises and have no await expression", and that it "uses type
// information to allow promise-returning functions to be marked as async
// without containing an await expression". Whether a returned expression is
// thenable is not visible in the syntax.
func (requireAwait) NeedsTypeChecker() bool { return true }
func (requireAwait) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindMethodDeclaration,
  }
}
func (requireAwait) Check(ctx *Context, node *shimast.Node) {
  if !hasAsyncModifier(node) {
    return
  }
  body := node.Body()
  // An empty function stands in for one that awaits elsewhere.
  if body == nil || body.Kind == shimast.KindBlock && len(body.Statements()) == 0 {
    return
  }
  if requireAwaitBodyHasAwait(body) {
    return
  }
  if requireAwaitHandsOnThenable(ctx, body) {
    return
  }
  startPos := keywordStart(ctx.File, node, "async")
  if startPos < 0 {
    ctx.Report(node, "Async function has no `await` expression.")
    return
  }
  ctx.ReportRange(startPos, startPos+len("async"), "Async function has no `await` expression.")
}

// isGeneratorFunction reports whether node is a `function*`, a `*method`, or the
// function-expression form thereof.
func isGeneratorFunction(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindFunctionDeclaration:
    return node.AsFunctionDeclaration().AsteriskToken != nil
  case shimast.KindFunctionExpression:
    return node.AsFunctionExpression().AsteriskToken != nil
  case shimast.KindMethodDeclaration:
    return node.AsMethodDeclaration().AsteriskToken != nil
  }
  return false
}

// requireAwaitBodyHasAwait reports whether body (or any descendant that
// is not itself a nested function-like scope) contains an `await`
// expression.
func requireAwaitBodyHasAwait(body *shimast.Node) bool {
  return anyOfFunctionBody(body, func(n *shimast.Node) bool {
    switch n.Kind {
    case shimast.KindAwaitExpression:
      return true
    case shimast.KindForOfStatement:
      // `for await (const x of source)` awaits every step of the iteration. It
      // is spelled as a for-of carrying an await modifier rather than as an
      // AwaitExpression, so a walker that looks only for the expression form
      // reports a function whose sole suspend point is the loop.
      return n.AsForInOrOfStatement().AwaitModifier != nil
    }
    // `await using` awaits the disposal at the end of its block.
    return isAwaitUsingDeclarationList(n)
  })
}

// anyOfFunctionBody reports whether matches accepts body or a node inside that
// no nested function owns. It stops at the first one. The body of an arrow can
// be such a function itself.
func anyOfFunctionBody(body *shimast.Node, matches func(*shimast.Node) bool) bool {
  var visit func(*shimast.Node) bool
  visit = func(n *shimast.Node) bool {
    return !isFunctionLikeKind(n) && (matches(n) || n.ForEachChild(visit))
  }
  return visit(body)
}

// useUnknownInCatchCallbackVariable requires the parameter of `.catch`
// and the second parameter of `.then` to be explicitly typed `unknown`.
// TypeScript 4.4+ types `try { } catch (e)` as `unknown` by default;
// promise chain callbacks still default to implicit `any`, so this rule
// closes that ergonomic gap. typescript-eslint:
// https://typescript-eslint.io/rules/use-unknown-in-catch-callback-variable/
//
// Type-aware: only fires when the receiver of `.catch` / `.then` is
// actually a Promise (rules out user-defined methods named `catch`).
// The annotation must be the keyword `unknown`; a rest parameter may write it
// as the first element of a tuple or array type. Every function that the
// argument can evaluate to is a callback, as in `on ? (e) => {} : (e) => {}`.
type useUnknownInCatchCallbackVariable struct{}

func (useUnknownInCatchCallbackVariable) Name() string {
  return "typescript/use-unknown-in-catch-callback-variable"
}
func (useUnknownInCatchCallbackVariable) NeedsTypeChecker() bool {
  return true
}
func (useUnknownInCatchCallbackVariable) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (useUnknownInCatchCallbackVariable) Check(ctx *Context, node *shimast.Node) {
  receiver, method, ok := promisePropertyAccessParts(node.Expression())
  if !ok || (method != "catch" && method != "then") {
    return
  }
  args := node.Arguments()
  position := 0
  if method == "then" {
    position = 1
  }
  // A spread in front may stand for any number of arguments.
  if len(args) <= position || args[0].Kind == shimast.KindSpreadElement {
    return
  }
  callbacks := functionsOfValue(args[position])
  if len(callbacks) == 0 || !isPromiseTypedExpression(ctx.Checker, ctx.Checker.GetTypeAtLocation(receiver)) {
    return
  }
  for _, callback := range callbacks {
    if parameter := firstPassedParameter(callback); parameter != nil {
      checkCatchCallbackParameter(ctx, parameter)
    }
  }
}

// functionsOfValue returns the functions written in place that an expression can
// evaluate to, in source order.
func functionsOfValue(node *shimast.Node) []*shimast.Node {
  node = unwrapReferenceExpression(node)
  switch node.Kind {
  case shimast.KindArrowFunction, shimast.KindFunctionExpression:
    return []*shimast.Node{node}
  case shimast.KindConditionalExpression:
    choice := node.AsConditionalExpression()
    return append(functionsOfValue(choice.WhenTrue), functionsOfValue(choice.WhenFalse)...)
  case shimast.KindBinaryExpression:
    expression := node.AsBinaryExpression()
    switch expression.OperatorToken.Kind {
    case shimast.KindCommaToken:
      return functionsOfValue(expression.Right)
    case shimast.KindBarBarToken, shimast.KindAmpersandAmpersandToken, shimast.KindQuestionQuestionToken:
      return append(functionsOfValue(expression.Left), functionsOfValue(expression.Right)...)
    }
  }
  return nil
}

// firstPassedParameter returns the parameter that takes the first argument of a
// call, or nil. A `this` parameter in front of it takes none.
func firstPassedParameter(fn *shimast.Node) *shimast.Node {
  for _, parameter := range fn.Parameters() {
    if identifierText(parameter.Name()) != "this" {
      return parameter
    }
  }
  return nil
}

// checkCatchCallbackParameter reports the parameter that takes the reason of a
// rejection unless it is written as `unknown`.
func checkCatchCallbackParameter(ctx *Context, node *shimast.Node) {
  param := node.AsParameterDeclaration()
  if param.Type == nil {
    ctx.Report(node, "Catch callback parameter should be explicitly typed `unknown`.")
    return
  }
  annotationText := nodeText(ctx.File, param.Type)
  annotation := param.Type
  if param.DotDotDotToken != nil {
    // A rest parameter types the reason by its first element.
    annotation = firstElementType(annotation)
  }
  if annotation == nil || annotation.Kind != shimast.KindUnknownKeyword {
    ctx.Report(param.Type, "Catch callback parameter must be typed `unknown`, not `"+annotationText+"`.")
  }
}

// firstElementType returns the type of the first element of an array or tuple
// type, or nil when the syntax does not tell.
func firstElementType(node *shimast.Node) *shimast.Node {
  switch node.Kind {
  case shimast.KindArrayType:
    return node.AsArrayTypeNode().ElementType
  case shimast.KindTupleType:
    elements := node.Elements()
    if len(elements) == 0 {
      return nil
    }
    first := elements[0]
    if first.Kind == shimast.KindNamedTupleMember {
      return first.AsNamedTupleMember().Type
    }
    return first
  }
  return nil
}

// onlyThrowError reports `throw` of a value that is statically known not to
// derive from `Error`. Throwing one loses the structured stack trace and
// breaks downstream `instanceof Error` checks. typescript-eslint:
// https://typescript-eslint.io/rules/only-throw-error/
type onlyThrowError struct{}

func (onlyThrowError) Name() string { return "typescript/only-throw-error" }
func (onlyThrowError) NeedsTypeChecker() bool {
  return true
}
func (onlyThrowError) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindThrowStatement}
}
func (onlyThrowError) Check(ctx *Context, node *shimast.Node) {
  if isNonErrorReason(ctx, node.Expression()) {
    ctx.Report(node, "Throw an Error object instead of a non-Error value.")
  }
}

// isNonErrorReason reports whether the type of a thrown or rejected value says
// that it is no `Error`. A type that says nothing about the value passes, and
// so does a caught value that is passed on.
func isNonErrorReason(ctx *Context, value *shimast.Node) bool {
  value = stripParens(value)
  t := ctx.Checker.GetTypeAtLocation(value)
  return !isCaughtValue(ctx, value) && !typeDescends(ctx.Checker, t, func(part *shimchecker.Type) bool {
    // `unknown` narrowed by truthiness is an empty type that nothing declares.
    return part.Flags()&(typeFlagsOpen|shimchecker.TypeFlagsNonPrimitive) != 0 ||
      part.Flags()&shimchecker.TypeFlagsObject != 0 && part.Symbol() == nil && len(ctx.Checker.GetPropertiesOfType(part)) == 0 ||
      typeIsLibraryInstance(ctx.Checker, part, "Error")
  })
}

// isCaughtValue reports whether node names the variable of a `catch` clause or
// the reason that a promise gives to its rejection handler.
func isCaughtValue(ctx *Context, node *shimast.Node) bool {
  if node.Kind != shimast.KindIdentifier {
    return false
  }
  symbol := ctx.Checker.GetSymbolAtLocation(node)
  if symbol == nil {
    return false
  }
  declaration := shimast.SymbolValueDeclarationOf(symbol)
  if declaration == nil || declaration.Parent == nil {
    return false
  }
  owner := declaration.Parent
  if owner.Kind == shimast.KindCatchClause {
    return true
  }
  if declaration.Kind != shimast.KindParameter || firstPassedParameter(owner) != declaration {
    return false
  }
  call := callTaking(owner)
  _, method, ok := promiseCallMethod(call)
  if !ok || method != "catch" && method != "then" {
    return false
  }
  handlers := call.Arguments.Nodes
  if method == "then" {
    // The first callback takes the value, which nobody threw.
    handlers = handlers[1:]
  }
  return len(handlers) != 0 && unwrapReferenceExpression(handlers[0]) == owner
}

func init() {
  Register(requireAwait{})
  Register(useUnknownInCatchCallbackVariable{})
  Register(onlyThrowError{})
}

// requireAwaitHandsOnThenable reports whether the function body hands a
// thenable to its caller.
//
// Upstream exempts these deliberately: `async function f() { return g() }`
// marks the async contract for callers and forwards the inner promise, which
// is a use of `async` rather than a leftover from a refactor. A generator does
// the same when it yields a promise, which only an async one awaits, or
// delegates to an async iterable. The walk stops at nested function-like scopes
// for the same reason the await walk does — an inner closure's `return` belongs
// to that closure.
//
// A concise arrow body (`async () => g()`) is the returned expression itself
// rather than a block, and is classified directly.
func requireAwaitHandsOnThenable(ctx *Context, body *shimast.Node) bool {
  if body.Kind != shimast.KindBlock {
    return requireAwaitExpressionIsThenable(ctx, body)
  }
  return anyOfFunctionBody(body, func(n *shimast.Node) bool {
    if n.Kind != shimast.KindReturnStatement && n.Kind != shimast.KindYieldExpression || n.Expression() == nil {
      return false
    }
    if n.Kind == shimast.KindYieldExpression && n.AsYieldExpression().AsteriskToken != nil {
      source := n.Expression()
      return hasCallableWellKnownSymbolProperty(ctx.Checker, source, ctx.Checker.GetTypeAtLocation(source), "asyncIterator")
    }
    return requireAwaitExpressionIsThenable(ctx, n.Expression())
  })
}

// requireAwaitExpressionIsThenable reports whether a part of the type of expr
// is thenable. An `any` tells of no promise, so it exempts nothing.
func requireAwaitExpressionIsThenable(ctx *Context, expr *shimast.Node) bool {
  return isThenableAtLocation(ctx.Checker, expr, ctx.Checker.GetTypeAtLocation(expr))
}
