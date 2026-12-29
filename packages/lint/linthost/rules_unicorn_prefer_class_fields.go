// unicorn/prefer-class-fields: a constructor that starts by assigning literals
// to `this.field` spells by hand what a class field declares. The field is
// shorter and shows the member at the class level.
//
// AST-only: read the constructor's statements in order and report each `=` of a
// literal to a member of `this`. A field takes its value before the whole
// constructor body, so the first statement of any other form ends the reading,
// `super()` included. So do a second assignment of the same member, a parameter
// property of that name and `__proto__`, which may run an inherited setter. A
// method or an accessor of that name ends it as well, and is reported only as
// the first assignment.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-class-fields.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferClassFields struct{}

func (unicornPreferClassFields) Name() string { return "unicorn/prefer-class-fields" }
func (unicornPreferClassFields) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindConstructor}
}
func (unicornPreferClassFields) Check(ctx *Context, node *shimast.Node) {
  body := node.AsConstructorDeclaration().Body
  if body == nil {
    return
  }
  seen := map[string]bool{"__proto__": true}
  for _, parameter := range node.Parameters() {
    if name, ok := parameterPropertyName(parameter); ok {
      seen[name] = true
    }
  }
  first := true
  for _, statement := range body.Statements() {
    if statement.Kind == shimast.KindEmptyStatement {
      continue
    }
    member, ok := unicornLiteralAssignedMember(statement)
    if !ok || seen[*member.staticKey] {
      return
    }
    seen[*member.staticKey] = true
    field, prototype := unicornDeclaredMember(node.Parent, member)
    if member.private && !field && !prototype || prototype && !first {
      return
    }
    ctx.Report(statement.Expression(), "Prefer class field declarations over constructor assignments to `this.field`.")
    if prototype {
      return
    }
    first = false
  }
}

// unicornLiteralAssignedMember returns the member of `this` that a statement
// sets to a literal.
func unicornLiteralAssignedMember(statement *shimast.Node) (referenceMember, bool) {
  if statement.Kind != shimast.KindExpressionStatement {
    return referenceMember{}, false
  }
  expression := stripParens(statement.Expression())
  if expression.Kind != shimast.KindBinaryExpression {
    return referenceMember{}, false
  }
  assignment := expression.AsBinaryExpression()
  if assignment.OperatorToken.Kind != shimast.KindEqualsToken || !unicornIsLiteralValue(assignment.Right) {
    return referenceMember{}, false
  }
  member, ok := referenceMemberParts(stripParens(assignment.Left))
  return member, ok && member.staticKey != nil && stripParens(member.object).Kind == shimast.KindThisKeyword
}

// unicornDeclaredMember reports whether the class declares the member as a field
// of the instance, or in a way that a new field would hide or repeat.
func unicornDeclaredMember(class *shimast.Node, member referenceMember) (field, prototype bool) {
  for _, declaration := range class.Members() {
    name := declaration.Name()
    if member.private {
      if name == nil || name.Kind != shimast.KindPrivateIdentifier || shimast.NodeText(name) != *member.staticKey {
        continue
      }
    } else if !namesKey(name, *member.staticKey) {
      continue
    }
    switch {
    case hasModifier(declaration, shimast.KindStaticKeyword):
      // A static member shares its name with an instance one, unless private.
      prototype = prototype || member.private
    case declaration.Kind == shimast.KindPropertyDeclaration:
      field = true
    default:
      prototype = true
    }
  }
  return field, prototype
}

// unicornIsLiteralValue reports whether node is a literal, or an array or object
// of literals alone. It looks through `as const` and no other type wrapper.
// Upstream looks through none.
func unicornIsLiteralValue(node *shimast.Node) bool {
  node = stripParens(node)
  switch node.Kind {
  case shimast.KindRegularExpressionLiteral:
    return true
  case shimast.KindAsExpression, shimast.KindTypeAssertionExpression:
    return shimast.IsConstAssertion(node) && unicornIsLiteralValue(node.Expression())
  case shimast.KindSatisfiesExpression, shimast.KindNonNullExpression:
    return false
  case shimast.KindArrayLiteralExpression:
    for _, element := range node.AsArrayLiteralExpression().Elements.Nodes {
      if element.Kind != shimast.KindOmittedExpression && !unicornIsLiteralValue(element) {
        return false
      }
    }
    return true
  case shimast.KindObjectLiteralExpression:
    for _, property := range node.AsObjectLiteralExpression().Properties.Nodes {
      if property.Kind != shimast.KindPropertyAssignment || !unicornIsLiteralValue(property.AsPropertyAssignment().Initializer) {
        return false
      }
      if _, ok := staticPropertyName(property.Name()); !ok {
        return false
      }
    }
    return true
  }
  _, ok := referenceStaticPropertyKey(node)
  return ok
}

func init() {
  Register(unicornPreferClassFields{})
}
