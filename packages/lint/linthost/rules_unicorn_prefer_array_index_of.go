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
  callee, arguments := node.Expression(), node.Arguments()
  if callee.Kind != shimast.KindPropertyAccessExpression || len(arguments) != 1 || hasQuestionDot(node) {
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
  fn := stripParens(arguments[0])
  switch fn.Kind {
  case shimast.KindArrowFunction:
  case shimast.KindFunctionExpression:
    if fn.AsFunctionExpression().AsteriskToken != nil {
      return
    }
  default:
    return
  }
  if hasModifier(fn, shimast.KindAsyncKeyword) || len(fn.Parameters()) != 1 {
    return
  }
  parameter := fn.Parameters()[0].AsParameterDeclaration()
  name := identifierText(parameter.Name())
  if name == "" || parameter.DotDotDotToken != nil || parameter.Initializer != nil {
    return
  }
  comparison := unicornPreferArrayIndexOfBodyExpression(fn.Body())
  if comparison == nil || comparison.OperatorToken.Kind != shimast.KindEqualsEqualsEqualsToken {
    return
  }
  value := comparison.Right
  if identifierText(stripParens(comparison.Left)) != name {
    if identifierText(stripParens(value)) != name {
      return
    }
    value = comparison.Left
  }
  if unicornReadsItsCallback(ctx, value, fn) {
    return
  }
  ctx.Report(node, "Prefer `Array#"+replacement+"()` over `Array#"+method+"(x => x === value)`.")
}

// unicornPreferArrayIndexOfBodyExpression normalizes the function body to
// the comparison expression: a concise arrow body returns its expression,
// a block body with a single `return expr;` returns the expression.
func unicornPreferArrayIndexOfBodyExpression(body *shimast.Node) *shimast.BinaryExpression {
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
  body = stripParens(body)
  if body == nil || body.Kind != shimast.KindBinaryExpression {
    return nil
  }
  return body.AsBinaryExpression()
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
