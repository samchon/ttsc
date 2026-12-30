// What a class or an interface holds, what it extends and implements, and what its
// constructor does by its syntax alone.
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// classMembers returns the member list of a class declaration or expression.
func classMembers(class *shimast.Node) []*shimast.Node {
  return class.ClassLikeData().Members.Nodes
}

// containerMembers returns the direct child member/statement list of a
// container node (interface, type literal, class, module block, block, or
// source file). Returns nil for node kinds that don't have member lists.
func containerMembers(node *shimast.Node) []*shimast.Node {
  switch node.Kind {
  case shimast.KindInterfaceDeclaration:
    return node.AsInterfaceDeclaration().Members.Nodes
  case shimast.KindTypeLiteral:
    return node.AsTypeLiteralNode().Members.Nodes
  case shimast.KindClassDeclaration, shimast.KindClassExpression:
    return classMembers(node)
  case shimast.KindModuleBlock:
    return node.AsModuleBlock().Statements.Nodes
  case shimast.KindBlock:
    return node.AsBlock().Statements.Nodes
  case shimast.KindSourceFile:
    return node.AsSourceFile().Statements.Nodes
  }
  return nil
}

// heritageClauses returns the `extends` and `implements` clauses of a class or an
// interface.
func heritageClauses(node *shimast.Node) []*shimast.Node {
  var clauses *shimast.NodeList
  if class := node.ClassLikeData(); class != nil {
    clauses = class.HeritageClauses
  } else if node.Kind == shimast.KindInterfaceDeclaration {
    clauses = node.AsInterfaceDeclaration().HeritageClauses
  }
  if clauses == nil {
    return nil
  }
  return clauses.Nodes
}

// heritageTypes returns every entry of the heritage clauses of a class or an
// interface.
func heritageTypes(node *shimast.Node) []*shimast.Node {
  var types []*shimast.Node
  for _, clause := range heritageClauses(node) {
    if list := clause.AsHeritageClause().Types; list != nil {
      types = append(types, list.Nodes...)
    }
  }
  return types
}

// isHeritageType reports whether node is an entry of an `extends` or
// `implements` clause, where only a name can stand: neither `T[]` nor a
// primitive. The parser makes such an entry a type reference like any other.
func isHeritageType(node *shimast.Node) bool {
  return node.Parent != nil && node.Parent.Kind == shimast.KindHeritageClause
}

// isTypeOnlyHeritage reports whether node is an entry of an `implements` clause
// or of the `extends` clause of an interface. Such an entry reads a type. The base
// of a class is a value, and `f<string>` outside a clause is one too. The parser
// makes an entry that is a name a type reference, and leaves any other one an
// expression with type arguments.
func isTypeOnlyHeritage(node *shimast.Node) bool {
  clause := node.Parent
  return clause.Kind == shimast.KindHeritageClause &&
    (clause.AsHeritageClause().Token == shimast.KindImplementsKeyword ||
      clause.Parent.Kind == shimast.KindInterfaceDeclaration)
}

// superclassExpression returns the expression a class extends, without its type
// arguments, or nil.
func superclassExpression(class *shimast.Node) *shimast.Node {
  if class.ClassLikeData() == nil {
    return nil
  }
  for _, clause := range heritageClauses(class) {
    heritage := clause.AsHeritageClause()
    if heritage.Token == shimast.KindExtendsKeyword && heritage.Types != nil && len(heritage.Types.Nodes) != 0 {
      return heritage.Types.Nodes[0].AsExpressionWithTypeArguments().Expression
    }
  }
  return nil
}

// classExtendsAnother reports whether a class has a base.
func classExtendsAnother(class *shimast.Node) bool {
  return superclassExpression(class) != nil
}

// isParameterProperty reports whether a parameter of a constructor declares a
// member of the class. The mask is the compiler's own, so it knows `override` too.
func isParameterProperty(param *shimast.Node) bool {
  return param != nil &&
    param.ModifierFlags()&shimast.ModifierFlagsParameterPropertyModifier != 0
}

// parameterPropertyName returns the name of the member that a parameter declares.
func parameterPropertyName(param *shimast.Node) (string, bool) {
  if !isParameterProperty(param) {
    return "", false
  }
  name := identifierText(param.Name())
  return name, name != ""
}

// hasParameterProperty reports whether a parameter of a constructor declares a
// member. The constructor then does work even when its body is empty.
func hasParameterProperty(constructor *shimast.Node) bool {
  return slices.ContainsFunc(constructor.Parameters(), isParameterProperty)
}

// isPlainSuperForwarder reports whether `stmt` is exactly
// `super(...name);` (an expression statement wrapping a CallExpression
// whose callee is the `super` keyword and whose only argument is a
// SpreadElement over an identifier) AND the constructor parameter list
// is exactly `(...name)` over the same identifier, or the name is
// `arguments` and every parameter is plain. Type annotations on
// the rest parameter are allowed — `(...args: unknown[])` still
// forwards unchanged.
func isPlainSuperForwarder(params []*shimast.Node, stmt *shimast.Node) bool {
  if stmt.Kind != shimast.KindExpressionStatement {
    return false
  }
  call := stripParens(stmt.Expression())
  if call.Kind != shimast.KindCallExpression || call.Expression().Kind != shimast.KindSuperKeyword ||
    len(call.Arguments()) != 1 || call.Arguments()[0].Kind != shimast.KindSpreadElement {
    return false
  }
  forwarded := identifierText(stripParens(call.Arguments()[0].Expression()))
  if slices.ContainsFunc(params, func(param *shimast.Node) bool { return !isPlainParameter(param) }) {
    return false
  }
  if forwarded == "arguments" {
    // `arguments` holds every caller argument, whatever plain parameters name.
    return true
  }
  // Only a single rest parameter preserves every caller argument. Zero or
  // fixed positional parameters filter additional arguments; even a fixed
  // prefix plus a rest changes missing arguments into explicit undefined.
  return len(params) == 1 && params[0].AsParameterDeclaration().DotDotDotToken != nil &&
    identifierText(params[0].Name()) == forwarded
}

// isPlainParameter reports whether a parameter only names its argument, as `name`
// and `...name` do. A pattern, a default value and a decorator do more, and a
// name that is still to be typed is none. A type annotation does not change what
// the parameter holds.
func isPlainParameter(param *shimast.Node) bool {
  declaration := param.AsParameterDeclaration()
  return declaration.Initializer == nil && declaration.QuestionToken == nil && len(param.Decorators()) == 0 &&
    identifierText(param.Name()) != ""
}
