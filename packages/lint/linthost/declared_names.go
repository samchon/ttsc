package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// declaredNameKinds are the declarations whose names the naming rules check.
var declaredNameKinds = []shimast.Kind{
  shimast.KindVariableDeclaration,
  shimast.KindParameter,
  shimast.KindFunctionDeclaration,
  shimast.KindFunctionExpression,
  shimast.KindClassDeclaration,
  shimast.KindClassExpression,
  shimast.KindImportClause,
  shimast.KindNamespaceImport,
  shimast.KindImportSpecifier,
  shimast.KindImportEqualsDeclaration,
  shimast.KindPropertyDeclaration,
  shimast.KindMethodDeclaration,
  shimast.KindGetAccessor,
  shimast.KindSetAccessor,
}

// declaredNamesOf returns the names that one of these declarations gives to
// bindings or class members. A function without a body is an overload or a type
// and gives none, nor do its parameters.
func declaredNamesOf(node *shimast.Node) []*shimast.Node {
  switch node.Kind {
  case shimast.KindVariableDeclaration:
    return bindingIdentifierNodes(node.Name())
  case shimast.KindParameter:
    if node.Parent == nil || node.Parent.Body() == nil {
      return nil
    }
    return bindingIdentifierNodes(node.Name())
  case shimast.KindFunctionDeclaration:
    if node.Body() == nil {
      return nil
    }
  case shimast.KindMethodDeclaration, shimast.KindGetAccessor, shimast.KindSetAccessor:
    // The method of an object literal is a key of it.
    if node.Parent == nil || node.Parent.Kind == shimast.KindObjectLiteralExpression ||
      node.Body() == nil && !hasModifier(node, shimast.KindAbstractKeyword) {
      return nil
    }
  }
  name := node.Name()
  if name == nil || name.Kind != shimast.KindIdentifier && name.Kind != shimast.KindPrivateIdentifier {
    return nil
  }
  return []*shimast.Node{name}
}

// declaredNameText returns a declared name without the `#` of a private one.
func declaredNameText(name *shimast.Node) string {
  return strings.TrimPrefix(name.Text(), "#")
}
