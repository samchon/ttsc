package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// namingRuleDeclarationKinds are the declarations whose names the naming rules
// check.
var namingRuleDeclarationKinds = []shimast.Kind{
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

// namingRuleDeclaredNames returns the names that one of
// namingRuleDeclarationKinds gives to bindings or class members. Object-literal
// methods and accessors, and bodyless function or non-abstract method overloads
// (along with their parameters), are omitted.
func namingRuleDeclaredNames(node *shimast.Node) []*shimast.Node {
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

// variableDeclarations returns the declarators of a variable statement.
func variableDeclarations(stmt *shimast.Node) []*shimast.Node {
  return stmt.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes
}

// variableStatementBindingNodes returns every identifier node that a
// `var`/`let`/`const` statement binds, including those inside patterns.
func variableStatementBindingNodes(stmt *shimast.Node) []*shimast.Node {
  var nodes []*shimast.Node
  for _, declaration := range variableDeclarations(stmt) {
    nodes = append(nodes, bindingIdentifierNodes(declaration.Name())...)
  }
  return nodes
}

// bindingNamesOf returns every identifier name that variable or parameter
// declarations bind, including those inside destructuring patterns.
func bindingNamesOf(declarations []*shimast.Node) []string {
  var names []string
  for _, declaration := range declarations {
    for _, name := range bindingIdentifierNodes(declaration.Name()) {
      names = append(names, identifierText(name))
    }
  }
  return names
}

// variableStatementBindingNames returns every name a `var`/`let`/`const`
// statement declares, including those inside destructuring patterns.
func variableStatementBindingNames(stmt *shimast.Node) []string {
  return bindingNamesOf(variableDeclarations(stmt))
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
