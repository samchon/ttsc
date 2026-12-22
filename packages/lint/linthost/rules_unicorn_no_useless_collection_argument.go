// unicorn/no-useless-collection-argument: `new Set()`, `new Map()`,
// `new WeakSet()`, and `new WeakMap()` already start empty. Passing an
// explicit `null`, `undefined`, `[]` or `""` reads as if the author meant to
// seed the collection with entries but came up empty — it adds noise
// without changing behavior. The same values are useless behind `??`, because
// the constructors take a nullish argument: `new Set(a ?? [])`.
//
// The constructors have to be the global ones.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-useless-collection-argument.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoUselessCollectionArgument struct{}

func (unicornNoUselessCollectionArgument) Name() string {
  return "unicorn/no-useless-collection-argument"
}
func (unicornNoUselessCollectionArgument) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNewExpression}
}
func (unicornNoUselessCollectionArgument) Check(ctx *Context, node *shimast.Node) {
  arguments := node.Arguments()
  if len(arguments) != 1 || readsGlobal(ctx, node.Expression(), "Set", "Map", "WeakSet", "WeakMap") == "" {
    return
  }
  argument := stripParens(arguments[0])
  if argument.Kind == shimast.KindBinaryExpression {
    fallback := argument.AsBinaryExpression()
    if fallback.OperatorToken.Kind != shimast.KindQuestionQuestionToken {
      return
    }
    argument = stripParens(fallback.Right)
  }
  if unicornIsEmptyCollectionSource(argument) {
    ctx.Report(node, "Don't pass a useless initializer to `new <Collection>()`.")
  }
}

// unicornIsEmptyCollectionSource reports whether a collection made from node
// starts empty.
func unicornIsEmptyCollectionSource(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindNullKeyword:
    return true
  case shimast.KindIdentifier:
    return identifierText(node) == "undefined"
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return stringLiteralText(node) == ""
  case shimast.KindArrayLiteralExpression:
    return len(node.Elements()) == 0
  }
  return false
}

func init() {
  Register(unicornNoUselessCollectionArgument{})
}
