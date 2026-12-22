// typescript/no-unsafe-member-access: reading a property off a value
// whose static type is `any` silently yields another `any`, and the
// next operation on that result is unchecked too. `x.foo.bar.baz` is
// the cascade that lets a single `any` propagate through an entire
// expression tree. typescript-eslint:
// https://typescript-eslint.io/rules/no-unsafe-member-access/
//
// Type-aware. The rule visits dotted access (`x.foo`) and computed
// access (`x[k]`) and reports when the receiver or the key resolves to `any`. As
// with the rest of the unsafe-* family `unknown` is intentionally NOT
// flagged: it forces a narrowing assertion before the access, which is
// the explicit ergonomic the upstream rule pushes toward.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noUnsafeMemberAccess struct{}

func (noUnsafeMemberAccess) Name() string { return "typescript/no-unsafe-member-access" }
func (noUnsafeMemberAccess) NeedsTypeChecker() bool {
  return true
}
func (noUnsafeMemberAccess) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindPropertyAccessExpression,
    shimast.KindElementAccessExpression,
  }
}
func (noUnsafeMemberAccess) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  var receiver *shimast.Node
  switch node.Kind {
  case shimast.KindPropertyAccessExpression:
    if access := node.AsPropertyAccessExpression(); access != nil {
      receiver = access.Expression
    }
  case shimast.KindElementAccessExpression:
    if access := node.AsElementAccessExpression(); access != nil {
      receiver = access.Expression
    }
  }
  if receiver == nil || noUnsafeMemberAccessNamesType(node) {
    return
  }
  if typeIsUnsafeAny(ctx.Checker.GetTypeAtLocation(receiver)) && !noUnsafeMemberAccessInherits(ctx, receiver) {
    ctx.Report(node, "Unsafe member access on a value typed as `any`. Narrow the receiver to a concrete type before reading a property.")
  }
  if node.Kind != shimast.KindElementAccessExpression {
    return
  }
  key := node.AsElementAccessExpression().ArgumentExpression
  if key != nil && typeIsUnsafeAny(ctx.Checker.GetTypeAtLocation(key)) {
    ctx.Report(key, "Unsafe member access by a key typed as `any`. Narrow the key to a concrete type before reading a property with it.")
  }
}

// noUnsafeMemberAccessInherits reports whether receiver got its `any` from an
// access that is reported already. Only the first access of `a.b.c` on an `any`
// is the cause.
func noUnsafeMemberAccessInherits(ctx *Context, receiver *shimast.Node) bool {
  receiver = stripParens(receiver)
  if receiver == nil {
    return false
  }
  switch receiver.Kind {
  case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
    return typeIsUnsafeAny(ctx.Checker.GetTypeAtLocation(receiver.Expression()))
  }
  return false
}

// noUnsafeMemberAccessNamesType reports whether node belongs to the dotted name
// of an interface behind `implements`, or behind `extends` of an interface.
func noUnsafeMemberAccessNamesType(node *shimast.Node) bool {
  for node.Parent != nil && node.Parent.Kind == shimast.KindPropertyAccessExpression {
    node = node.Parent
  }
  return node.Parent != nil && node.Parent.Kind == shimast.KindExpressionWithTypeArguments &&
    isRestrictedTypeHeritage(node.Parent)
}

func init() {
  Register(noUnsafeMemberAccess{})
}
