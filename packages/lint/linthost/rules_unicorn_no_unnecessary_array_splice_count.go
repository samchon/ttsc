// unicorn/no-unnecessary-array-splice-count reports exactly two-argument
// splice/toSpliced calls whose count repeats the receiver's length or Infinity.
// Ordinary array methods omit this count to select the tail. Additional insertion
// arguments and lengths belonging to another receiver remain meaningful.
//
// The shared structural reference comparator excludes repeated calls. This AST
// baseline assumes ordinary array methods and Infinity, and reports without edits.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-unnecessary-array-splice-count.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoUnnecessaryArraySpliceCount struct{}

func (unicornNoUnnecessaryArraySpliceCount) Name() string {
  return "unicorn/no-unnecessary-array-splice-count"
}
func (unicornNoUnnecessaryArraySpliceCount) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornNoUnnecessaryArraySpliceCount) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil || call.Expression.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  access := call.Expression.AsPropertyAccessExpression()
  if access == nil {
    return
  }
  method := identifierText(access.Name())
  if method != "splice" && method != "toSpliced" {
    return
  }
  if !unicornUnnecessaryCountArgument(node.Arguments(), access.Expression) {
    return
  }
  ctx.Report(call.Arguments.Nodes[1], "Use `splice(start)` without the count — `.length` / `Infinity` is the default.")
}

// unicornUnnecessaryCountArgument reports whether the second of exactly two
// arguments is Infinity or the length of the receiver. A spread before it moves
// its place. Structural reference comparison excludes effectful repeated calls.
func unicornUnnecessaryCountArgument(arguments []*shimast.Node, receiver *shimast.Node) bool {
  if len(arguments) != 2 || arguments[0].Kind == shimast.KindSpreadElement {
    return false
  }
  node := stripParens(arguments[1])
  if object, name, ok := propertyAccessParts(node); ok {
    return name == "length" && sameReferenceExpression(object, receiver) ||
      name == "POSITIVE_INFINITY" && identifierText(stripParens(object)) == "Number"
  }
  if node.Kind == shimast.KindIdentifier {
    return identifierText(node) == "Infinity"
  }
  return false
}

func init() {
  Register(unicornNoUnnecessaryArraySpliceCount{})
}
