package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// tracedValue follows a name through the variables that nothing writes to again.
// It returns the value behind it, or the function, class or import that declares
// it, or else the last name it reached.
func tracedValue(ctx *Context, node *shimast.Node) *shimast.Node {
  seen := map[*shimast.Node]bool{}
  for {
    node = unwrapReferenceExpression(node)
    if node == nil || node.Kind != shimast.KindIdentifier || seen[node] {
      return node
    }
    seen[node] = true
    binding := lexicalScopesOf(ctx, node).bindingOf(node)
    if binding == nil {
      return node
    }
    switch binding.declaration.Kind {
    case shimast.KindFunctionDeclaration, shimast.KindFunctionExpression,
      shimast.KindClassDeclaration, shimast.KindClassExpression,
      shimast.KindImportClause, shimast.KindImportSpecifier, shimast.KindNamespaceImport,
      shimast.KindImportEqualsDeclaration:
      return binding.declaration
    case shimast.KindVariableDeclaration:
      initializer := binding.declaration.Initializer()
      if initializer == nil || binding.declaration.Name() != binding.name || securityFactsOf(ctx).writes(ctx, binding) {
        return node
      }
      node = initializer
    default:
      return node
    }
  }
}

// constantInitializer returns what the `const` that the identifier reads was set
// to, or nil.
func constantInitializer(ctx *Context, identifier *shimast.Node) *shimast.Node {
  binding := lexicalScopesOf(ctx, identifier).bindingOf(identifier)
  if binding == nil || binding.declaration.Kind != shimast.KindVariableDeclaration {
    return nil
  }
  declaration := binding.declaration.AsVariableDeclaration()
  if declaration.Name() != binding.name || !shimast.IsConst(binding.declaration.Parent) {
    return nil
  }
  return declaration.Initializer
}

// constantValue returns the primitive that an expression spells, with its kind:
// a literal, a template or a concatenation of such values, and a name that
// stands for one. It evaluates no call and no arithmetic.
func constantValue(ctx *Context, node *shimast.Node) (value, kind string, ok bool) {
  return constantValueWithin(ctx, node, map[*shimast.Node]bool{})
}

// constantValueWithin evaluates one part of a constant. The values in progress
// are open, and one that needs itself, as in `var a = a + "b"`, is no constant.
func constantValueWithin(ctx *Context, node *shimast.Node, open map[*shimast.Node]bool) (value, kind string, ok bool) {
  node = tracedValue(ctx, node)
  if node == nil || open[node] {
    return "", "", false
  }
  open[node] = true
  defer delete(open, node)
  switch node.Kind {
  case shimast.KindTemplateExpression:
    template := node.AsTemplateExpression()
    value = template.Head.Text()
    for _, span := range template.TemplateSpans.Nodes {
      part, _, known := constantValueWithin(ctx, span.Expression(), open)
      if !known {
        return "", "", false
      }
      value += part + span.AsTemplateSpan().Literal.Text()
    }
    return value, "string", true
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    if binary.OperatorToken.Kind != shimast.KindPlusToken {
      return "", "", false
    }
    left, leftKind, leftKnown := constantValueWithin(ctx, binary.Left, open)
    right, rightKind, rightKnown := constantValueWithin(ctx, binary.Right, open)
    if !leftKnown || !rightKnown || leftKind != "string" && rightKind != "string" {
      return "", "", false
    }
    return left + right, "string", true
  case shimast.KindPrefixUnaryExpression:
    prefix := node.AsPrefixUnaryExpression()
    if prefix.Operator != shimast.KindMinusToken && prefix.Operator != shimast.KindPlusToken {
      return "", "", false
    }
    value, kind, ok = constantValueWithin(ctx, prefix.Operand, open)
    if !ok || kind != "number" {
      return "", "", false
    }
    if prefix.Operator == shimast.KindMinusToken && value != "0" {
      if positive, negative := strings.CutPrefix(value, "-"); negative {
        value = positive
      } else {
        value = "-" + value
      }
    }
    return value, kind, true
  }
  return referencePrimitiveValue(node)
}
