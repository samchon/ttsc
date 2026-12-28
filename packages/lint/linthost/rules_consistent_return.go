// consistentReturn reports a function whose `return` statements
// disagree on shape: at least one `return X;` carries a value and at
// least one bare `return;` (or implicit fall-through from the body)
// returns nothing. The resulting `T | undefined` return shape almost
// always indicates a missed branch — readers expect every caller to
// receive `T`, but a path leaks `undefined`.
// https://eslint.org/docs/latest/rules/consistent-return
//
// Conservative baseline: the walk stops at nested function-like
// boundaries so an inner closure's `return` does not get attributed
// to the surrounding function. Constructors are excluded — the
// language semantics of `return` inside `new`-invoked constructors
// are governed by `no-constructor-return` instead. Arrow functions
// with concise (expression-body) form are also excluded because they
// implicitly return their expression and have no `return` statement
// to disagree with.
package linthost

import (
  "unicode"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type consistentReturn struct{}

func (consistentReturn) Name() string { return "consistent-return" }
func (consistentReturn) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindMethodDeclaration,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
  }
}
func (consistentReturn) Check(ctx *Context, node *shimast.Node) {
  body := node.Body()
  if body == nil || body.Kind != shimast.KindBlock {
    return
  }
  withValue := false
  withoutValue := false
  walkConsistentReturnBody(body, func(ret *shimast.Node) {
    if ret.Expression() != nil {
      withValue = true
    } else {
      withoutValue = true
    }
  })
  if withValue && withoutValue {
    ctx.Report(node, "Function expected to either always or never specify a return value.")
    return
  }
  // A function that returns a value on at least one path but can
  // also fall through the end of its block leaks an implicit
  // `undefined`. Flag it the same as the explicit mix above.
  if withValue && !isConstructorFunction(node) && statementListCompletion(body.Statements()).normal {
    ctx.Report(node, "Function expected to either always or never specify a return value.")
  }
}

// isConstructorFunction reports whether a function is meant for `new`, which
// supplies the result where its body ends: its own name starts with a capital.
func isConstructorFunction(node *shimast.Node) bool {
  if node.Kind != shimast.KindFunctionDeclaration && node.Kind != shimast.KindFunctionExpression {
    return false
  }
  first, _ := utf8.DecodeRuneInString(identifierText(node.Name()))
  return unicode.ToLower(first) != first
}

// walkConsistentReturnBody visits every `return` statement inside
// `root` without crossing nested function-like scopes. Nested
// function-likes report their own returns through their own visit.
func walkConsistentReturnBody(root *shimast.Node, visit func(*shimast.Node)) {
  walkFunctionBody(root, func(node *shimast.Node) {
    if node.Kind == shimast.KindReturnStatement {
      visit(node)
    }
  })
}

// getterMayReturnUndefined reports whether a getter body has a path that yields
// no value: a `return` without one, or an end that control can reach. Unlike
// ESLint it passes over a bare `return` that no path reaches, and one whose
// result a `finally` block replaces.
func getterMayReturnUndefined(body *shimast.Node) bool {
  completion := statementListCompletion(body.Statements())
  return completion.normal || completion.returnsNothing
}

// isConstantTrue reports whether a loop condition is a literal that always
// holds, such as `true` or `1`.
func isConstantTrue(node *shimast.Node) bool {
  always, _ := literalTruthiness(node)
  return always
}

func init() {
  Register(consistentReturn{})
}
