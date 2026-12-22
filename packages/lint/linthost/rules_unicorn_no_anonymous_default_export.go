// unicorn/no-anonymous-default-export: `export default function () {}`
// and `export default class {}` (and the arrow-function equivalent)
// leave the exported value without a local binding name. Stack traces,
// dev-tools labels, and downstream `import X from …` all rebind to the
// importer's chosen name, so the export site contributes nothing to
// readability. Giving the function/class a name keeps the original
// identifier visible everywhere.
//
// TypeScript-Go's parser splits the forms. `export default <expression>` is an
// ExportAssignment, and `export default function …` / `class …` is a
// declaration with `export` and `default` modifiers. The overload signatures of
// such a function share one name with its implementation, which is reported
// alone. CommonJS has `module.exports = …` and `exports = …` at the top level.
//
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-anonymous-default-export.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoAnonymousDefaultExport struct{}

func (unicornNoAnonymousDefaultExport) Name() string {
  return "unicorn/no-anonymous-default-export"
}
func (unicornNoAnonymousDefaultExport) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindBinaryExpression,
    shimast.KindExportAssignment,
    shimast.KindFunctionDeclaration,
    shimast.KindClassDeclaration,
  }
}
func (unicornNoAnonymousDefaultExport) Check(ctx *Context, node *shimast.Node) {
  anonymous := false
  switch node.Kind {
  case shimast.KindBinaryExpression:
    assignment := node.AsBinaryExpression()
    anonymous = assignment.OperatorToken.Kind == shimast.KindEqualsToken &&
      node.Parent.Kind == shimast.KindExpressionStatement && node.Parent.Parent.Kind == shimast.KindSourceFile &&
      (readsGlobalMember(ctx, assignment.Left, "module", "exports") || readsGlobal(ctx, assignment.Left, "exports") != "") &&
      unicornIsAnonymousDefinition(assignment.Right)
  case shimast.KindExportAssignment:
    assignment := node.AsExportAssignment()
    anonymous = !assignment.IsExportEquals && unicornIsAnonymousDefinition(assignment.Expression)
  case shimast.KindFunctionDeclaration, shimast.KindClassDeclaration:
    anonymous = node.Name() == nil && hasModifier(node, shimast.KindExportKeyword) && hasModifier(node, shimast.KindDefaultKeyword) &&
      (node.Kind == shimast.KindClassDeclaration || node.Body() != nil)
  }
  if anonymous {
    ctx.Report(node, "Give a name to the default export.")
  }
}

// unicornIsAnonymousDefinition reports whether node is a function or class
// expression without a name of its own.
func unicornIsAnonymousDefinition(node *shimast.Node) bool {
  node = stripParens(node)
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindArrowFunction:
    return true
  case shimast.KindFunctionExpression, shimast.KindClassExpression:
    return node.Name() == nil
  }
  return false
}

func init() {
  Register(unicornNoAnonymousDefaultExport{})
}
