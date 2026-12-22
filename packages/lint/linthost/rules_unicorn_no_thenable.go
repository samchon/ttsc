// unicorn/no-thenable: an object that exposes a callable `then` property
// becomes accidentally thenable — the runtime's `Promise.resolve(value)`
// pipeline treats every such value as a promise, so awaiting it invokes
// the user's `then` instead of resolving to the object itself. This is a
// common source of surprises in plain data objects and class shapes that
// were never intended as promises.
//
// AST-only: dispatch on every property-defining node form (data
// property, class field, method, shorthand property, getter, setter) and
// fire when the name is `then`, `"then"` or `["then"]`. A key of a
// destructuring assignment reads the property and is left alone.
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
  }
}
func (unicornNoThenable) Check(ctx *Context, node *shimast.Node) {
  if staticPropertyKey(nil, node.Name()) == "then" && !isDestructuringAssignmentTarget(node) {
    ctx.Report(node, "Don't define a property named `then` — it makes the object accidentally thenable.")
  }
}

func init() {
  Register(unicornNoThenable{})
}
