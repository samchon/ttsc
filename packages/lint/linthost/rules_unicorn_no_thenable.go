// unicorn/no-thenable: an object that exposes a callable `then` property
// becomes accidentally thenable — the runtime's `Promise.resolve(value)`
// pipeline treats every such value as a promise, so awaiting it invokes
// the user's `then` instead of resolving to the object itself. This is a
// common source of surprises in plain data objects and class shapes that
// were never intended as promises.
//
// AST-only: dispatch on every property-defining node form (data
// property, class field, method, shorthand property, getter, setter) and
// fire when the name is `then`, `"then"` or `["then"]`, also through a name that
// stands for the text. A key of a destructuring assignment reads the property
// and is left alone. An assignment to the member, `Object.defineProperty`,
// `Reflect.defineProperty` and `Object.fromEntries` define it as well, and so
// does an export of a module, whose namespace `await import()` resolves.
// Upstream leaves out an exported enum and `export * as then`, which add the
// name to the namespace like any other export.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-thenable.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoThenable struct{}

func (unicornNoThenable) Name() string { return "unicorn/no-thenable" }
func (unicornNoThenable) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindPropertyAssignment,
    shimast.KindMethodDeclaration,
    shimast.KindShorthandPropertyAssignment,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
    shimast.KindPropertyDeclaration,
    shimast.KindBinaryExpression,
    shimast.KindCallExpression,
    shimast.KindVariableStatement,
    shimast.KindFunctionDeclaration,
    shimast.KindClassDeclaration,
    shimast.KindEnumDeclaration,
    shimast.KindExportSpecifier,
    shimast.KindNamespaceExport,
  }
}
func (unicornNoThenable) Check(ctx *Context, node *shimast.Node) {
  switch node.Kind {
  case shimast.KindBinaryExpression:
    assignment := node.AsBinaryExpression()
    if !isAssignmentOperator(assignment.OperatorToken.Kind) {
      return
    }
    target := stripParens(assignment.Left)
    member, ok := referenceMemberParts(target)
    if ok && !member.private && (member.staticKey != nil && *member.staticKey == "then" || spellsThen(ctx, member.dynamicKey)) {
      reportThenable(ctx, target)
    }
  case shimast.KindCallExpression:
    for _, key := range thenKeysOfCall(ctx, node) {
      reportThenable(ctx, key)
    }
  case shimast.KindVariableStatement:
    if !hasModifier(node, shimast.KindExportKeyword) {
      return
    }
    list := node.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
    for _, declaration := range list.Declarations.Nodes {
      for _, name := range bindingIdentifierNodes(declaration.Name()) {
        if identifierText(name) == "then" {
          reportThenable(ctx, name)
        }
      }
    }
  case shimast.KindFunctionDeclaration, shimast.KindClassDeclaration, shimast.KindEnumDeclaration:
    if identifierText(node.Name()) == "then" && hasModifier(node, shimast.KindExportKeyword) &&
      !hasModifier(node, shimast.KindDefaultKeyword) {
      reportThenable(ctx, node.Name())
    }
  case shimast.KindExportSpecifier:
    if moduleExportNameText(node.Name()) == "then" && !node.AsExportSpecifier().IsTypeOnly &&
      !node.Parent.Parent.AsExportDeclaration().IsTypeOnly {
      reportThenable(ctx, node)
    }
  case shimast.KindNamespaceExport:
    if moduleExportNameText(node.Name()) == "then" && !node.Parent.AsExportDeclaration().IsTypeOnly {
      reportThenable(ctx, node)
    }
  default:
    name := node.Name()
    named := namesKey(name, "then") || name.Kind == shimast.KindComputedPropertyName && spellsThen(ctx, name.Expression())
    if named && !isDestructuringAssignmentTarget(node) {
      reportThenable(ctx, node)
    }
  }
}

// spellsThen reports whether an expression is known to give the text `then`.
func spellsThen(ctx *Context, node *shimast.Node) bool {
  value, kind, _ := constantValue(ctx, node)
  return kind == "string" && value == "then"
}

func reportThenable(ctx *Context, node *shimast.Node) {
  ctx.Report(node, "Don't define a property named `then` — it makes the object accidentally thenable.")
}

// thenKeysOfCall returns the nodes by which a call of a global function names a
// property `then` that it defines.
func thenKeysOfCall(ctx *Context, node *shimast.Node) []*shimast.Node {
  callee, arguments := node.Expression(), node.Arguments()
  if len(arguments) > 2 && arguments[0].Kind != shimast.KindSpreadElement &&
    (readsGlobalMember(ctx, callee, "Object", "defineProperty") || readsGlobalMember(ctx, callee, "Reflect", "defineProperty")) {
    if spellsThen(ctx, arguments[1]) {
      return arguments[1:2]
    }
    return nil
  }
  if len(arguments) != 1 || !readsGlobalMember(ctx, callee, "Object", "fromEntries") {
    return nil
  }
  entries := stripParens(arguments[0])
  if entries.Kind != shimast.KindArrayLiteralExpression {
    return nil
  }
  var keys []*shimast.Node
  for _, entry := range entries.AsArrayLiteralExpression().Elements.Nodes {
    if entry = stripParens(entry); entry.Kind != shimast.KindArrayLiteralExpression {
      continue
    }
    if pair := entry.AsArrayLiteralExpression().Elements.Nodes; len(pair) != 0 && spellsThen(ctx, pair[0]) {
      keys = append(keys, pair[0])
    }
  }
  return keys
}

func init() {
  Register(unicornNoThenable{})
}
