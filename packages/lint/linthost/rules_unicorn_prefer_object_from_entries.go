// unicorn/prefer-object-from-entries reports a reducer that only adds one
// property per element to an empty object, which `Object.fromEntries` says in
// one call without copying the object for every element, and lodash's
// `fromPairs`.
//
// AST-only. The reducer is an arrow function without a block whose body is
// `({ ...object, [key]: value })` or `Object.assign(object, { [key]: value })`,
// and the seed is `{}` or `Object.create(null)`. A property that reads the
// object, as a counter does, needs the reducer and is left alone. No edit is
// supplied: a seed of `Object.create(null)` has no prototype, while the result
// of `Object.fromEntries` has one.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-object-from-entries.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferObjectFromEntries struct{}

func (unicornPreferObjectFromEntries) Name() string {
  return "unicorn/prefer-object-from-entries"
}
func (unicornPreferObjectFromEntries) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferObjectFromEntries) Check(ctx *Context, node *shimast.Node) {
  callee := node.Expression()
  if callee.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  arguments := node.Arguments()
  switch identifierText(callee.Name()) {
  case "fromPairs":
    library := identifierText(callee.Expression())
    if (library == "_" || library == "lodash") && len(arguments) == 1 && arguments[0].Kind != shimast.KindSpreadElement {
      ctx.Report(node, "Prefer `Object.fromEntries(…)` over `"+library+".fromPairs(…)`.")
    }
  case "reduce":
    if len(arguments) == 2 && unicornIsEmptyObject(ctx, arguments[1]) && unicornAddsOneProperty(ctx, stripParens(arguments[0])) {
      ctx.Report(node, "Prefer `Object.fromEntries(…)` over a reducer that adds one property per element.")
    }
  }
}

// unicornIsEmptyObject reports whether expression is `{}` or
// `Object.create(null)`.
func unicornIsEmptyObject(ctx *Context, expression *shimast.Node) bool {
  expression = stripParens(expression)
  switch expression.Kind {
  case shimast.KindObjectLiteralExpression:
    return len(expression.AsObjectLiteralExpression().Properties.Nodes) == 0
  case shimast.KindCallExpression:
    arguments := expression.Arguments()
    return len(arguments) == 1 && stripParens(arguments[0]).Kind == shimast.KindNullKeyword &&
      readsGlobalMember(ctx, expression.Expression(), "Object", "create")
  }
  return false
}

// unicornAddsOneProperty reports whether the reducer returns its object with one
// more property, which does not depend on the object.
func unicornAddsOneProperty(ctx *Context, reducer *shimast.Node) bool {
  if reducer.Kind != shimast.KindArrowFunction || hasModifier(reducer, shimast.KindAsyncKeyword) || len(reducer.Parameters()) == 0 {
    return false
  }
  object := identifierText(reducer.Parameters()[0].Name())
  if object == "" {
    return false
  }
  var property *shimast.Node
  switch body := stripParens(reducer.Body()); body.Kind {
  case shimast.KindObjectLiteralExpression:
    properties := body.AsObjectLiteralExpression().Properties.Nodes
    if len(properties) != 2 || properties[0].Kind != shimast.KindSpreadAssignment ||
      identifierText(stripParens(properties[0].AsSpreadAssignment().Expression)) != object {
      return false
    }
    property = properties[1]
  case shimast.KindCallExpression:
    arguments := body.Arguments()
    if len(arguments) != 2 || !readsGlobalMember(ctx, body.Expression(), "Object", "assign") ||
      identifierText(stripParens(arguments[0])) != object {
      return false
    }
    added := stripParens(arguments[1])
    if added.Kind != shimast.KindObjectLiteralExpression || len(added.AsObjectLiteralExpression().Properties.Nodes) != 1 {
      return false
    }
    property = added.AsObjectLiteralExpression().Properties.Nodes[0]
  }
  if property == nil || property.Kind != shimast.KindPropertyAssignment && property.Kind != shimast.KindShorthandPropertyAssignment {
    return false
  }
  reads := false
  walkDescendants(property, func(node *shimast.Node) {
    reads = reads || isValueReference(node) && identifierText(node) == object
  })
  return !reads
}

func init() {
  Register(unicornPreferObjectFromEntries{})
}
