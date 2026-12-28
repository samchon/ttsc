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

// bindingIdentifierNodes returns the identifiers that the name of a declaration
// binds: the name itself, or those of a pattern at any depth.
func bindingIdentifierNodes(node *shimast.Node) []*shimast.Node {
  if node == nil {
    return nil
  }
  if node.Kind == shimast.KindIdentifier {
    return []*shimast.Node{node}
  }
  pattern := node.AsBindingPattern()
  if pattern == nil || pattern.Elements == nil {
    return nil
  }
  var identifiers []*shimast.Node
  for _, elementNode := range pattern.Elements.Nodes {
    element := elementNode.AsBindingElement()
    if element != nil {
      identifiers = append(identifiers, bindingIdentifierNodes(element.Name())...)
    }
  }
  return identifiers
}

// nameIdentifierNodes returns the identifiers of any name: of a declaration, a
// member or a key. A computed name holds evaluated expressions and gives none,
// while the other names are no references to their own spelling.
func nameIdentifierNodes(name *shimast.Node) []*shimast.Node {
  if name == nil {
    return nil
  }
  switch name.Kind {
  case shimast.KindIdentifier:
    return []*shimast.Node{name}
  case shimast.KindObjectBindingPattern, shimast.KindArrayBindingPattern:
    return bindingIdentifierNodes(name)
  }
  return nil
}

// moduleExportNameText returns the name that an import or export specifier
// spells, as `a` or as `"a"`.
func moduleExportNameText(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  if text := identifierText(node); text != "" {
    return text
  }
  return stringLiteralText(node)
}
