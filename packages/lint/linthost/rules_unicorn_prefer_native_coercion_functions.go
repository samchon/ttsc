// unicorn/prefer-native-coercion-functions: an arrow that does nothing
// but pass its parameter to `String` / `Number` / `Boolean` / `BigInt`
// / `Symbol` is a wrapper around a function that already has the same
// signature. Passing the built-in reference directly drops a closure
// allocation, a stack frame, and a layer of indirection at every call
// site while reading as the operation it actually performs.
//
// AST-only: visit every function with a body but accessors and constructors.
// Fire when the function takes exactly one bare-identifier parameter AND does
// nothing but return a call of one of the named constructors with the parameter
// as the sole argument. An async function, a generator, a type predicate, a
// default and a rest parameter are more than a wrapper.
//
// A callback `x => x` that `filter`, `find`, `some` and the other methods with a
// tested result receive converts to a boolean as well, and wants `Boolean`.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-native-coercion-functions.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferNativeCoercionFunctions struct{}

func (unicornPreferNativeCoercionFunctions) Name() string {
  return "unicorn/prefer-native-coercion-functions"
}
func (unicornPreferNativeCoercionFunctions) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindArrowFunction, shimast.KindFunctionExpression,
    shimast.KindFunctionDeclaration, shimast.KindMethodDeclaration,
  }
}
func (unicornPreferNativeCoercionFunctions) Check(ctx *Context, node *shimast.Node) {
  params := node.Parameters()
  if len(params) != 1 {
    return
  }
  paramName := parameterIdentifierName(params[0])
  if paramName == "" {
    return
  }
  // A promise, an iterator, a default, a rest array and a type predicate are
  // each lost with the wrapper.
  if parameter := params[0].AsParameterDeclaration(); parameter.Initializer != nil || parameter.DotDotDotToken != nil {
    return
  }
  if hasModifier(node, shimast.KindAsyncKeyword) || isGeneratorFunction(node) {
    return
  }
  if result := node.Type(); result != nil && result.Kind == shimast.KindTypePredicate {
    return
  }
  value := unicornOnlyReturnedValue(node.Body())
  switch {
  case value == nil:
  case value.Kind == shimast.KindCallExpression:
    if unicornPreferNativeCoercionIsCoercion(value, paramName) && namesGlobal(ctx, value.Expression()) {
      ctx.Report(node, "Use the bare `String` / `Number` / `Boolean` / `BigInt` function reference instead of a wrapper.")
    }
  case identifierText(value) == paramName && unicornIsTestingCallback(node):
    ctx.Report(node, "Use the bare `Boolean` function reference instead of returning the argument to be tested.")
  }
}

// unicornIsTestingCallback reports whether function is the first argument of an
// array method that only tests what its callback returns.
func unicornIsTestingCallback(function *shimast.Node) bool {
  callback, call := outsideWrappers(function)
  if call == nil || call.Kind != shimast.KindCallExpression || hasQuestionDot(call) ||
    len(call.Arguments()) == 0 || call.Arguments()[0] != callback {
    return false
  }
  callee := stripParens(call.Expression())
  _, method, ok := propertyAccessParts(callee)
  if !ok || hasQuestionDot(callee) {
    return false
  }
  switch method {
  case "every", "filter", "find", "findLast", "findIndex", "findLastIndex", "some":
    return true
  }
  return false
}

// unicornPreferNativeCoercionIsCoercion reports whether `call` is a
// `String|Number|Boolean|BigInt|Symbol(<param>)` invocation where the
// single argument is the parameter identifier.
func unicornPreferNativeCoercionIsCoercion(call *shimast.Node, paramName string) bool {
  c := call.AsCallExpression()
  if c == nil || c.Expression == nil {
    return false
  }
  switch identifierText(c.Expression) {
  case "String", "Number", "Boolean", "BigInt", "Symbol":
  default:
    return false
  }
  if c.Arguments == nil || len(c.Arguments.Nodes) != 1 {
    return false
  }
  return identifierText(stripParens(c.Arguments.Nodes[0])) == paramName
}

func init() {
  Register(unicornPreferNativeCoercionFunctions{})
}
