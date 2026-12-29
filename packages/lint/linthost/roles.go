// What the place of a name says about it: a read or a write of a value, the name
// of a type, or no reference at all. `scopes.go` tells which declaration it means.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// isValueReference reports whether node is an identifier that stands for the
// value of a binding, as opposed to a member, key, label, type or declared name.
func isValueReference(node *shimast.Node) bool {
  if node == nil || node.Kind != shimast.KindIdentifier || node.Parent == nil {
    return false
  }
  switch parent := node.Parent; parent.Kind {
  case shimast.KindShorthandPropertyAssignment, shimast.KindExportAssignment:
    return true
  case shimast.KindPropertyAccessExpression:
    return parent.Expression() == node
  case shimast.KindTypeQuery, shimast.KindQualifiedName, shimast.KindMetaProperty,
    shimast.KindFunctionExpression, shimast.KindClassExpression:
    // The compiler takes both names of `typeof a.b` for expressions.
    return false
  case shimast.KindJsxOpeningElement, shimast.KindJsxSelfClosingElement, shimast.KindJsxClosingElement:
    // A lowercase tag names an element of the host, not a binding.
    return !isDOMTagName(identifierText(node))
  }
  return shimast.IsExpressionNode(node)
}

// namesValue reports whether node stands for a value, in the code, in a `typeof`
// type or in a type predicate. A change that takes the value away breaks each.
func namesValue(node *shimast.Node) bool {
  if isValueReference(node) {
    return true
  }
  for node.Parent.Kind == shimast.KindQualifiedName && node.Parent.AsQualifiedName().Left == node {
    node = node.Parent
  }
  switch parent := node.Parent; parent.Kind {
  case shimast.KindTypeQuery:
    return parent.AsTypeQueryNode().ExprName == node
  case shimast.KindTypePredicate:
    return parent.AsTypePredicateNode().ParameterName == node
  }
  return false
}

// isBindingReference reports whether an identifier stands for a value, a type or
// a namespace of the scopes around it. A place that it does not know counts as
// one.
func isBindingReference(node *shimast.Node) bool {
  switch parent := node.Parent; parent.Kind {
  case shimast.KindPropertyAccessExpression:
    return parent.Expression() == node
  case shimast.KindQualifiedName:
    return parent.AsQualifiedName().Left == node && holderOfPath(node).Kind != shimast.KindImportType
  case shimast.KindBindingElement:
    return parent.Initializer() == node
  case shimast.KindShorthandPropertyAssignment:
    return true
  case shimast.KindExportSpecifier:
    return parent.Parent.Parent.AsExportDeclaration().ModuleSpecifier == nil && parent.PropertyNameOrName() == node
  case shimast.KindJsxOpeningElement, shimast.KindJsxSelfClosingElement, shimast.KindJsxClosingElement:
    // `<div>` names an element of the platform, `<Div>` a component.
    return parent.TagName() != node || !shimscanner.IsIntrinsicJsxName(identifierText(node))
  case shimast.KindImportSpecifier, shimast.KindImportType, shimast.KindJsxNamespacedName,
    shimast.KindLabeledStatement, shimast.KindBreakStatement, shimast.KindContinueStatement:
    return false
  default:
    return parent.Name() != node
  }
}

// holderOfPath returns the node that holds the whole path `a.b.c` around a name
// in it, or the parent of a name that stands alone. The holder tells what the
// path means: the one of `import("a").b.c` starts at a module.
func holderOfPath(name *shimast.Node) *shimast.Node {
  holder := name.Parent
  for holder.Kind == shimast.KindQualifiedName {
    holder = holder.Parent
  }
  return holder
}

// isWrittenReference reports whether an identifier or a member is written rather
// than only read: an assignment/compound-assignment target, an update operand, a
// `delete` argument, or a destructuring-assignment target (the isLeftHandSide of
// eslint-plugin-unicorn).
func isWrittenReference(node *shimast.Node) bool {
  parent := node.Parent
  if parent == nil {
    return false
  }
  switch parent.Kind {
  case shimast.KindBinaryExpression:
    binary := parent.AsBinaryExpression()
    if binary != nil && binary.Left == node && binary.OperatorToken != nil &&
      isAssignmentOperator(binary.OperatorToken.Kind) {
      return true
    }
  case shimast.KindPrefixUnaryExpression, shimast.KindPostfixUnaryExpression:
    if updateOperand(parent) == node {
      return true
    }
  case shimast.KindDeleteExpression:
    del := parent.AsDeleteExpression()
    if del != nil && del.Expression == node {
      return true
    }
  }
  return isDestructuringAssignmentTarget(node)
}

// referencedTypeName returns the name by which a type reference, an
// `implements` clause or the `extends` clause of an interface reads a type. It
// returns nil for the base of a class, which is a value.
func referencedTypeName(node *shimast.Node) *shimast.Node {
  if node.Kind == shimast.KindTypeReference {
    return node.AsTypeReferenceNode().TypeName
  }
  if isTypeOnlyHeritage(node) {
    return node.Expression()
  }
  return nil
}
