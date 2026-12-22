// preferOptionalChain reports `a && a.b` / `a && a.b && a.b.c` and
// `a != null && a.b` chained boolean patterns and suggests `a?.b?.c`.
// The optional-chain form is shorter and short-circuits to `undefined`
// instead of the leftmost falsy value, which is almost always what the
// author wanted when guarding a property access against a nullish base.
//
// This is the AST-only baseline: the rule fires when the right-hand chain
// reads a member of the very reference that the left-hand side guards. Chains
// that cross a call with arguments are skipped, because `?.` would not
// evaluate those arguments.
// https://typescript-eslint.io/rules/prefer-optional-chain/
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type preferOptionalChain struct{}

func (preferOptionalChain) Name() string { return "typescript/prefer-optional-chain" }
func (preferOptionalChain) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression}
}
func (preferOptionalChain) Check(ctx *Context, node *shimast.Node) {
  if !preferOptionalChainGuardsRight(node) {
    return
  }
  // An outer `&&` that continues the chain reports all of it. Reporting
  // every inner conjunct as well would flood `a && a.b && a.b.c` with two
  // diagnostics on the same chain. In `a && a.b && c` the outer one guards
  // nothing, so the inner one reports.
  if outer := skipParents(node); outer.Parent != nil && outer.Parent.Kind == shimast.KindBinaryExpression &&
    outer.Parent.AsBinaryExpression().Left == outer && preferOptionalChainGuardsRight(outer.Parent) {
    return
  }
  ctx.Report(node, "Prefer an optional chain (`a?.b`) over `a && a.b` — shorter and short-circuits to `undefined` instead of the leftmost falsy value.")
}

// preferOptionalChainGuardsRight reports whether node is an `&&` whose left
// operand guards the object that its right operand reads.
func preferOptionalChainGuardsRight(node *shimast.Node) bool {
  expr := node.AsBinaryExpression()
  if expr.OperatorToken.Kind != shimast.KindAmpersandAmpersandToken {
    return false
  }
  guard := preferOptionalChainGuard(expr.Left)
  return guard != nil && preferOptionalChainReads(expr.Right, guard)
}

// preferOptionalChainGuard returns the expression that left tests for a
// missing value: itself, the other side of `!= null`, or what the last operand
// of an `&&` tests. It returns nil for another comparison.
func preferOptionalChainGuard(left *shimast.Node) *shimast.Node {
  left = stripParens(left)
  if left.Kind != shimast.KindBinaryExpression {
    return left
  }
  expr := left.AsBinaryExpression()
  switch expr.OperatorToken.Kind {
  case shimast.KindAmpersandAmpersandToken:
    return preferOptionalChainGuard(expr.Right)
  case shimast.KindExclamationEqualsToken, shimast.KindExclamationEqualsEqualsToken:
    if preferOptionalChainIsNullish(expr.Right) {
      return stripParens(expr.Left)
    }
    if preferOptionalChainIsNullish(expr.Left) {
      return stripParens(expr.Right)
    }
  }
  return nil
}

func preferOptionalChainIsNullish(node *shimast.Node) bool {
  node = stripParens(node)
  return node.Kind == shimast.KindNullKeyword || identifierText(node) == "undefined"
}

// preferOptionalChainReads reports whether the chain at node reads a member of
// guard. A call that reads no member, such as `a()`, has no object to fold, and
// an asserted object has a type that the guard does not test.
func preferOptionalChainReads(node, guard *shimast.Node) bool {
  for {
    node = stripParens(node)
    if node.Kind == shimast.KindNonNullExpression {
      node = node.Expression()
      continue
    }
    if node.Kind == shimast.KindCallExpression {
      call := node.AsCallExpression()
      if len(call.Arguments.Nodes) != 0 || stripParens(call.Expression).Kind != shimast.KindPropertyAccessExpression {
        return false
      }
      if sameReferenceExpression(call.Expression, guard) {
        return call.QuestionDotToken == nil
      }
      node = call.Expression
      continue
    }
    member, ok := referenceMemberParts(node)
    if !ok {
      return false
    }
    object := stripParens(member.object)
    if object.Kind == shimast.KindNonNullExpression {
      object = stripParens(object.Expression())
    }
    if object == unwrapReferenceExpression(object) && sameReferenceExpression(object, guard) {
      return !member.optional
    }
    node = object
  }
}

func init() {
  Register(preferOptionalChain{})
}
