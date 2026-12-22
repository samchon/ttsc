// unicorn/require-module-attributes: import / export `with { … }` clauses carry
// semantic information (`type: "json"`, `type: "css"`). An empty one serves no
// purpose and is almost always a mistake.
//
// AST-only: report an import or export declaration whose clause has no entry,
// and the second argument of `import("a", …)` when it is `{}` or when its `with`
// or `assert` is `{}`.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/require-module-attributes.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornRequireModuleAttributes struct{}

func (unicornRequireModuleAttributes) Name() string {
  return "unicorn/require-module-attributes"
}
func (unicornRequireModuleAttributes) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindImportDeclaration, shimast.KindExportDeclaration, shimast.KindCallExpression}
}
func (unicornRequireModuleAttributes) Check(ctx *Context, node *shimast.Node) {
  var clause *shimast.Node
  switch node.Kind {
  case shimast.KindImportDeclaration:
    clause = node.AsImportDeclaration().Attributes
  case shimast.KindExportDeclaration:
    clause = node.AsExportDeclaration().Attributes
  case shimast.KindCallExpression:
    if node.Expression().Kind == shimast.KindImportKeyword && len(node.Arguments()) > 1 {
      unicornCheckImportOptions(ctx, stripParens(node.Arguments()[1]))
    }
    return
  }
  if clause == nil {
    return
  }
  if attributes := clause.AsImportAttributes().Attributes; attributes == nil || len(attributes.Nodes) == 0 {
    ctx.Report(node, "Import/export `with {}` should have at least one attribute.")
  }
}

// unicornCheckImportOptions reports the options of an `import()` that name no
// attribute.
func unicornCheckImportOptions(ctx *Context, options *shimast.Node) {
  if options.Kind != shimast.KindObjectLiteralExpression {
    return
  }
  if objectLiteralIsEmpty(options) {
    ctx.Report(options, "The options of `import()` should have at least one attribute.")
    return
  }
  for _, property := range options.AsObjectLiteralExpression().Properties.Nodes {
    if property.Kind != shimast.KindPropertyAssignment {
      continue
    }
    name := identifierText(property.Name()) + stringLiteralText(property.Name())
    if value := stripParens(property.Initializer()); (name == "with" || name == "assert") && objectLiteralIsEmpty(value) {
      ctx.Report(value, "`"+name+"` should have at least one attribute.")
    }
  }
}

func init() {
  Register(unicornRequireModuleAttributes{})
}
