// unicorn/prefer-array-index-of: `arr.findIndex(x => x === value)` is
// the long-hand spelling of `arr.indexOf(value)`, and `findLastIndex` that of
// `lastIndexOf`. Both return the index of the matching element; `indexOf` is a
// direct comparison against a value and is faster, shorter, and clearer about
// intent.
//
// AST-only: visit each `CallExpression` whose callee is a property access of
// `findIndex` or `findLastIndex`. The single argument must be an arrow function
// or a function expression, neither async nor a generator, with exactly one
// plain parameter. The function body — concise body, or a block body whose
// single statement is a `return` — must be a strict-equality comparison
// between the parameter and a value. A value that reads the parameter, the
// function's own name, or its own `this` or `arguments` exists only inside the
// callback and keeps the call silent. Reports on the call.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-array-index-of.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferArrayIndexOf struct{}

func (unicornPreferArrayIndexOf) Name() string { return "unicorn/prefer-array-index-of" }
func (unicornPreferArrayIndexOf) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferArrayIndexOf) Check(ctx *Context, node *shimast.Node) {
  callee := node.Expression()
  if callee.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  method := identifierText(callee.Name())
  replacement := ""
  switch method {
  case "findIndex":
    replacement = "indexOf"
  case "findLastIndex":
    replacement = "lastIndexOf"
  default:
    return
  }
  if unicornSearchesForOneValue(ctx, node) {
    ctx.Report(node, "Prefer `Array#"+replacement+"()` over `Array#"+method+"(x => x === value)`.")
  }
}

// unicornSearchesForOneValue reports whether the only argument of call is a
// callback that compares its parameter by `===` with a value from outside it.
func unicornSearchesForOneValue(ctx *Context, call *shimast.Node) bool {
  arguments := call.Arguments()
  if len(arguments) != 1 || hasQuestionDot(call) {
    return false
  }
  fn := stripParens(arguments[0])
  if fn.Kind != shimast.KindArrowFunction && fn.Kind != shimast.KindFunctionExpression || isGeneratorFunction(fn) ||
    hasModifier(fn, shimast.KindAsyncKeyword) || len(fn.Parameters()) != 1 {
    return false
  }
  parameter := fn.Parameters()[0].AsParameterDeclaration()
  name := identifierText(parameter.Name())
  if name == "" || parameter.DotDotDotToken != nil || parameter.Initializer != nil {
    return false
  }
  body := unicornOnlyReturnedValue(fn.Body())
  if body == nil || body.Kind != shimast.KindBinaryExpression {
    return false
  }
  comparison := body.AsBinaryExpression()
  if comparison.OperatorToken.Kind != shimast.KindEqualsEqualsEqualsToken {
    return false
  }
  value := comparison.Right
  if identifierText(stripParens(comparison.Left)) != name {
    if identifierText(stripParens(value)) != name {
      return false
    }
    value = comparison.Left
  }
  return !unicornReadsItsCallback(ctx, value, fn)
}

// unicornOnlyReturnedValue returns the value of a function body that does
// nothing but return it: the expression body of an arrow, or the value of the
// `return` that is alone in a block. It returns nil for any other body.
func unicornOnlyReturnedValue(body *shimast.Node) *shimast.Node {
  if body == nil {
    return nil
  }
  if body.Kind == shimast.KindBlock {
    statements := body.AsBlock().Statements.Nodes
    if len(statements) != 1 || statements[0].Kind != shimast.KindReturnStatement {
      return nil
    }
    body = statements[0].AsReturnStatement().Expression
  }
  return stripParens(body)
}

// unicornReadsItsCallback reports whether value, an expression in the body of
// fn, takes something that only a call of fn supplies: its parameter, its own
// name, or for a function expression its `this` and `arguments`.
func unicornReadsItsCallback(ctx *Context, value, fn *shimast.Node) bool {
  parameter := fn.Parameters()[0]
  names := map[string]*shimast.Node{identifierText(fn.Name()): fn, identifierText(parameter.Name()): parameter}
  var reads func(node *shimast.Node, own bool) bool
  reads = func(node *shimast.Node, own bool) bool {
    switch node.Kind {
    case shimast.KindThisKeyword:
      return own
    case shimast.KindIdentifier:
      // `typeof x` as a type reads the parameter too.
      if !isValueReference(node) && node.Parent.Kind != shimast.KindTypeQuery {
        return false
      }
      name := identifierText(node)
      if own && name == "arguments" {
        return true
      }
      declaration := names[name]
      if declaration == nil {
        return false
      }
      binding := lexicalScopesOf(ctx, fn).bindingOf(node)
      return binding != nil && binding.declaration == declaration
    }
    if own && node.Kind != shimast.KindArrowFunction && (isFunctionLikeKind(node) || node.Kind == shimast.KindClassExpression || node.Kind == shimast.KindClassDeclaration) {
      own = false
    }
    return node.ForEachChild(func(child *shimast.Node) bool { return reads(child, own) })
  }
  return reads(value, fn.Kind == shimast.KindFunctionExpression)
}

func init() {
  Register(unicornPreferArrayIndexOf{})
}
