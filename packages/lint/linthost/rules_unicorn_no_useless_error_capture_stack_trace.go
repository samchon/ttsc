// unicorn/no-useless-error-capture-stack-trace: a built-in `Error` constructor
// captures the stack itself, so a subclass that captures it once more in its own
// constructor repeats the work.
//
// The rule reports `Error.captureStackTrace(this, MyError)` in the constructor of
// a class that extends a built-in error. The second argument must name the class
// itself, as `MyError`, `new.target` or `this.constructor`: another function
// removes frames the default capture keeps, and without one the constructor's own
// frame stays. Any other object has no stack without the call.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-useless-error-capture-stack-trace.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoUselessErrorCaptureStackTrace struct{}

func (unicornNoUselessErrorCaptureStackTrace) Name() string {
  return "unicorn/no-useless-error-capture-stack-trace"
}
func (unicornNoUselessErrorCaptureStackTrace) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornNoUselessErrorCaptureStackTrace) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call.Arguments == nil || len(call.Arguments.Nodes) != 2 ||
    stripParens(call.Arguments.Nodes[0]).Kind != shimast.KindThisKeyword ||
    !readsGlobalMember(ctx, call.Expression, "Error", "captureStackTrace") {
    return
  }
  scope := node.Parent
  for scope != nil && !isFunctionLikeKind(scope) {
    scope = scope.Parent
  }
  if scope == nil || scope.Kind != shimast.KindConstructor || !unicornCustomErrorDefinitionExtendsError(ctx, scope.Parent) {
    return
  }
  if !unicornNamesOwnClass(ctx, call.Arguments.Nodes[1], scope.Parent) {
    return
  }
  ctx.Report(node, "Don't call `Error.captureStackTrace(this, ...)` in an `Error` subclass — the default capture already happens.")
}

// unicornNamesOwnClass reports whether node, which stands in the constructor of
// class, reads that class.
func unicornNamesOwnClass(ctx *Context, node, class *shimast.Node) bool {
  node = stripParens(node)
  if node.Kind == shimast.KindMetaProperty {
    return nodeText(ctx.File, node) == "new.target"
  }
  if node.Kind == shimast.KindPropertyAccessExpression {
    return node.AsPropertyAccessExpression().QuestionDotToken == nil && identifierText(node.Name()) == "constructor" &&
      stripParens(node.Expression()).Kind == shimast.KindThisKeyword
  }
  if name := identifierText(node); name == "" || name != identifierText(class.Name()) {
    return false
  }
  binding := lexicalScopesOf(ctx, node).bindingOf(node)
  return binding != nil && binding.declaration == class
}

func init() {
  Register(unicornNoUselessErrorCaptureStackTrace{})
}
