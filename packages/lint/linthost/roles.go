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
    return parent.AsQualifiedName().Left == node
  case shimast.KindBindingElement:
    return parent.Initializer() == node
  case shimast.KindShorthandPropertyAssignment:
    return true
  case shimast.KindExportSpecifier:
    return parent.Parent.Parent.AsExportDeclaration().ModuleSpecifier == nil && parent.PropertyNameOrName() == node
  case shimast.KindImportSpecifier, shimast.KindLabeledStatement, shimast.KindBreakStatement, shimast.KindContinueStatement:
    return false
  default:
    return parent.Name() != node
  }
}

// isValueReferenceIdentifier reports whether an Identifier node occupies a
// value-reference position rather than a non-reference role that merely
// reuses the same text. A rule that matches identifiers by text alone would
// otherwise take these positions, which bind no value, for a read:
//
//   - the `name` of a property access (`o.x`) or qualified name (`A.x`);
//   - an object-literal property key (`{ x: 1 }`) or shorthand key;
//   - a statement label (`x:` / `break x`);
//   - a type reference (`: x`) whose `TypeName` is the identifier;
//   - the tag of an intrinsic JSX element (`<x />`).
//
// Classification is by the identifier's parent node kind and slot, never
// by text. Any unrecognized parent is treated as a value reference
// (safety first: an unclassified position keeps declining).
func isValueReferenceIdentifier(node *shimast.Node) bool {
  parent := node.Parent
  if parent == nil {
    return true
  }
  switch parent.Kind {
  case shimast.KindPropertyAccessExpression:
    // `o.x`: only the object expression is a reference; the member name
    // is a property, not a binding.
    access := parent.AsPropertyAccessExpression()
    return access == nil || access.Name() != node
  case shimast.KindQualifiedName:
    // `A.x` in type position: the right side is a property name.
    qn := parent.AsQualifiedName()
    return qn == nil || qn.Right != node
  case shimast.KindPropertyAssignment:
    // `{ x: target }`: the key is not a reference; the value is.
    assign := parent.AsPropertyAssignment()
    return assign == nil || assign.Name() != node
  // `{ x }`: an object-literal shorthand is a VALUE READ of binding `x`
  // (object destructuring parses as KindBindingElement and is handled
  // elsewhere). It falls through to the default `true` so a
  // use-before-declaration gate sees the forward reference and declines.
  case shimast.KindLabeledStatement:
    // `x:` label — a statement label shares no namespace with values.
    lbl := parent.AsLabeledStatement()
    return lbl == nil || lbl.Label != node
  case shimast.KindBreakStatement:
    brk := parent.AsBreakStatement()
    return brk == nil || brk.Label != node
  case shimast.KindContinueStatement:
    cont := parent.AsContinueStatement()
    return cont == nil || cont.Label != node
  case shimast.KindTypeReference:
    // `: x` — a type reference lives in the type namespace.
    ref := parent.AsTypeReferenceNode()
    return ref == nil || ref.TypeName != node
  case shimast.KindJsxOpeningElement, shimast.KindJsxSelfClosingElement, shimast.KindJsxClosingElement:
    // `<div>` names an element of the platform, `<Div>` a component.
    return parent.TagName() != node || !shimscanner.IsIntrinsicJsxName(identifierText(node))
  }
  return true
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
