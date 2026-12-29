package graph

import shimast "github.com/microsoft/typescript-go/shim/ast"

// structuralMemberName replaces anonymous type/class binder containers with
// the declaration that names them. An unbound literal has no stable owner.
func structuralMemberName(symbol *shimast.Symbol) (string, bool) {
  if symbol == nil {
    return "", false
  }
  for _, declaration := range shimast.SymbolDeclarationsOf(symbol) {
    parent := declaration.Parent
    if parent == nil {
      continue
    }
    var owner string
    switch {
    case parent.Kind == shimast.KindTypeLiteral:
      owner = typeLiteralOwner(parent)
    case parent.Kind == shimast.KindClassExpression:
      owner = classExpressionOwner(parent)
    case isParameterProperty(declaration):
      if class := parent.Parent; class.Kind == shimast.KindClassExpression {
        owner = classExpressionOwner(class)
      } else {
        owner = qualifiedName(class.Symbol())
      }
    }
    if owner != "" {
      return appendObjectMemberName(owner, simpleName(symbol)), true
    }
  }
  return "", false
}

// typeLiteralOwner follows only type structure with a named declaration owner;
// a function return or parameter type is not a property of that function.
func typeLiteralOwner(literal *shimast.Node) string {
  for node := literal.Parent; node != nil; node = node.Parent {
    switch node.Kind {
    case shimast.KindUnionType, shimast.KindIntersectionType, shimast.KindParenthesizedType:
      continue
    case shimast.KindTypeAliasDeclaration, shimast.KindPropertySignature, shimast.KindPropertyDeclaration:
      return qualifiedName(node.Symbol())
    }
    break
  }
  return ""
}

// typeLiteralMembers enumerates statically owned literal members once in AST
// order, including literals nested under named properties and intersections.
func typeLiteralMembers(typeNode *shimast.Node) []*shimast.Node {
  if typeNode == nil {
    return nil
  }
  var members []*shimast.Node
  var walk func(*shimast.Node)
  walk = func(node *shimast.Node) {
    if node.Kind == shimast.KindTypeLiteral {
      literal := node.AsTypeLiteralNode()
      if typeLiteralOwner(node) == "" {
        return
      }
      for _, member := range literal.Members.Nodes {
        if _, ok := staticObjectMemberName(member.Name()); !ok {
          continue
        }
        members = append(members, member)
        walkType := member.Type()
        if walkType != nil {
          walk(walkType)
        }
      }
      return
    }
    switch node.Kind {
    case shimast.KindUnionType, shimast.KindIntersectionType, shimast.KindParenthesizedType:
      node.ForEachChild(func(child *shimast.Node) bool { walk(child); return false })
    }
  }
  walk(typeNode)
  return members
}

// isParameterProperty admits constructor parameters with a property modifier,
// leaving ordinary parameters local to their constructor.
func isParameterProperty(node *shimast.Node) bool {
  return node.Kind == shimast.KindParameter && node.Parent != nil && node.Parent.Kind == shimast.KindConstructor &&
    shimast.GetCombinedModifierFlags(node)&shimast.ModifierFlagsParameterPropertyModifier != 0
}

// boundClassExpression unwraps the transparent expression forms around a
// variable's class initializer, without guessing classes returned by factories.
func boundClassExpression(binding *shimast.Node) *shimast.Node {
  if node := unwrapExpression(binding.Initializer()); node != nil && node.Kind == shimast.KindClassExpression {
    return node
  }
  return nil
}

// classExpressionOwner uses the outer binding even for a named expression;
// its internal class name is private to that expression's body.
//
// A destructuring pattern is no symbol, so the first name it declares stands
// for it, in braces, whether or not the class has a name of its own. A scope
// declares a name once, which keeps two such classes apart, and no identifier
// has a brace, which keeps their members apart from those of a type with that
// name (samchon/ttsc#4050). A pattern that declares nothing names no owner.
func classExpressionOwner(expression *shimast.Node) string {
  if binding := classExpressionBinding(expression); binding != nil {
    return qualifiedName(binding.Symbol())
  }
  parent := wrappedParent(expression)
  if parent.Kind != shimast.KindVariableDeclaration {
    return ""
  }
  symbol := firstPatternSymbol(parent.Name())
  if symbol == nil {
    return ""
  }
  name := "{" + simpleName(symbol) + "}"
  if prefix := containerPrefix(symbol); prefix != "" {
    return prefix + "." + name
  }
  return name
}

// firstPatternSymbol returns the symbol of the first name that a destructuring
// pattern declares, or nil for a pattern without a name and for no pattern.
func firstPatternSymbol(name *shimast.Node) *shimast.Symbol {
  if name == nil || !shimast.IsBindingPattern(name) {
    return nil
  }
  for _, element := range name.AsBindingPattern().Elements.Nodes {
    if symbol := element.Symbol(); symbol != nil && shimast.SymbolNameOf(symbol) != "" {
      return symbol
    }
    if symbol := firstPatternSymbol(element.Name()); symbol != nil {
      return symbol
    }
  }
  return nil
}

// classExpressionBinding preserves the actual declaration behind an owner
// name, so a shadowing local cannot borrow a same-named indexed value.
func classExpressionBinding(expression *shimast.Node) *shimast.Node {
  if parent := wrappedParent(expression); parent.Kind == shimast.KindVariableDeclaration && parent.Symbol() != nil {
    return parent
  }
  return nil
}
