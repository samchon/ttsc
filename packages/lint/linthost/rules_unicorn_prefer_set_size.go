// unicorn/prefer-set-size: `[...set].length` materializes the entire Set
// into a throwaway array just to read its element count. `Set#size` is a
// constant-time property that returns the same value without the
// allocation, and reads more naturally for the intent the code expresses.
//
// AST-only: visit each `PropertyAccessExpression`, match when the
// accessed property is named `length` AND the receiver is an
// array-literal expression whose only element is a SpreadElement (i.e.
// `[...x]`). `x` must be a Set by the file's own words: a `new Set(...)`, a
// constant that holds one, or a variable or parameter annotated `Set` or
// `ReadonlySet`. A string or a generator has no `size`.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-set-size.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferSetSize struct{}

func (unicornPreferSetSize) Name() string { return "unicorn/prefer-set-size" }
func (unicornPreferSetSize) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPropertyAccessExpression}
}
func (unicornPreferSetSize) Check(ctx *Context, node *shimast.Node) {
  access := node.AsPropertyAccessExpression()
  if access == nil {
    return
  }
  if identifierText(access.Name()) != "length" {
    return
  }
  receiver := stripParens(access.Expression)
  if receiver == nil || receiver.Kind != shimast.KindArrayLiteralExpression {
    return
  }
  arr := receiver.AsArrayLiteralExpression()
  if arr == nil || arr.Elements == nil || len(arr.Elements.Nodes) != 1 {
    return
  }
  only := arr.Elements.Nodes[0]
  if only == nil || only.Kind != shimast.KindSpreadElement || !unicornIsSet(ctx, only.Expression()) {
    return
  }
  ctx.Report(node, "Prefer `Set#size` over `[...set].length`.")
}

// unicornIsSet reports whether the file shows that expression is a Set: it
// creates one, or names a constant that holds a new one or a variable or
// parameter of that type.
func unicornIsSet(ctx *Context, expression *shimast.Node) bool {
  expression = unwrapReferenceExpression(expression)
  if unicornCreatesSet(ctx, expression) {
    return true
  }
  if expression.Kind != shimast.KindIdentifier {
    return false
  }
  binding := lexicalScopesOf(ctx, expression).bindingOf(expression)
  if binding == nil || binding.declaration.Name() != binding.name {
    return false
  }
  declaration := binding.declaration
  switch declaration.Kind {
  case shimast.KindVariableDeclaration, shimast.KindParameter:
  default:
    return false
  }
  if annotation := declaration.Type(); annotation != nil {
    if annotation.Kind != shimast.KindTypeReference {
      return false
    }
    switch identifierText(annotation.AsTypeReferenceNode().TypeName) {
    case "Set", "ReadonlySet":
      return true
    }
    return false
  }
  return declaration.Kind == shimast.KindVariableDeclaration &&
    declaration.Parent.Flags&shimast.NodeFlagsBlockScoped == shimast.NodeFlagsConst &&
    unicornCreatesSet(ctx, unwrapReferenceExpression(declaration.AsVariableDeclaration().Initializer))
}

// unicornCreatesSet reports whether expression is a `new Set(...)`.
func unicornCreatesSet(ctx *Context, expression *shimast.Node) bool {
  if expression == nil || expression.Kind != shimast.KindNewExpression {
    return false
  }
  callee := stripParens(expression.Expression())
  return identifierText(callee) == "Set" && namesGlobal(ctx, callee)
}

func init() {
  Register(unicornPreferSetSize{})
}
