// unicorn/prefer-top-level-await: ES modules support top-level `await`, which
// produces a flat sequence and surfaces rejections through the host. Outside
// functions, classes and namespaces the rule reports
//
//   - a promise chain, a call of `.then`, `.catch` or `.finally`;
//   - an async function called where it is written, `(async () => { … })()`;
//   - a call of an async function that the file declares, `main()`.
//
// AST-only. A chain is reported once, at its outermost call. A promise that
// is awaited already, kept in a variable, discarded by `void`, or handed to
// `Promise.all` and its siblings, also as a branch of `?:`, `&&`, `||` or `??`,
// is left alone, and so are generators and the
// `.cjs` and `.cts` files, which cannot await at the top level.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-top-level-await.md
package linthost

import (
  "path"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferTopLevelAwait struct{}

func (unicornPreferTopLevelAwait) Name() string { return "unicorn/prefer-top-level-await" }
func (unicornPreferTopLevelAwait) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferTopLevelAwait) Check(ctx *Context, node *shimast.Node) {
  callee := stripParens(node.Expression())
  message := ""
  switch {
  case callee.Kind == shimast.KindPropertyAccessExpression:
    if !unicornContinuesPromise(callee) {
      return
    }
    message = "Prefer top-level `await` over promise chains in ES modules."
  case isPlainAsyncFunction(callee):
    message = "Prefer top-level `await` over an async function called where it is written."
  case callee.Kind == shimast.KindIdentifier:
    message = "Prefer top-level `await` over calling an async function without it."
  default:
    return
  }
  if !unicornMayAwaitAt(node) || unicornPromiseIsHandled(ctx, node) {
    return
  }
  if callee.Kind == shimast.KindIdentifier && !unicornNamesAsyncFunction(ctx, callee) {
    return
  }
  switch strings.ToLower(path.Ext(string(ctx.File.FileName()))) {
  case ".cjs", ".cts":
    return
  }
  ctx.Report(node, message)
}

// unicornMayAwaitAt reports whether node runs with the body of the file.
func unicornMayAwaitAt(node *shimast.Node) bool {
  for parent := node.Parent; parent != nil; parent = parent.Parent {
    switch parent.Kind {
    case shimast.KindClassDeclaration, shimast.KindClassExpression, shimast.KindModuleDeclaration:
      return false
    }
    if isFunctionLikeKind(parent) {
      return false
    }
  }
  return true
}

// unicornContinuesPromise reports whether access is a method of a promise that
// takes a callback.
func unicornContinuesPromise(access *shimast.Node) bool {
  switch identifierText(access.Name()) {
  case "then", "catch", "finally":
    return true
  }
  return false
}

// unicornPromiseIsHandled reports whether the promise of call is awaited, kept
// in a variable, discarded by `void`, collected by a method of `Promise`, or
// continued by a later call of its chain, which is the one to report.
func unicornPromiseIsHandled(ctx *Context, call *shimast.Node) bool {
  promise := skipParents(call)
  parent := promise.Parent
  switch parent.Kind {
  case shimast.KindPropertyAccessExpression:
    return unicornContinuesPromise(parent) && parent.Parent.Kind == shimast.KindCallExpression && parent.Parent.Expression() == parent
  case shimast.KindAwaitExpression, shimast.KindVoidExpression, shimast.KindVariableDeclaration:
    return true
  case shimast.KindBinaryExpression:
    if assignment := parent.AsBinaryExpression(); isAssignmentOperator(assignment.OperatorToken.Kind) {
      return assignment.Right == promise
    }
  }
  if parent = unicornValueParent(promise); parent.Kind != shimast.KindArrayLiteralExpression || parent.Parent.Kind != shimast.KindCallExpression {
    return false
  }
  for _, method := range []string{"all", "allSettled", "any", "race"} {
    if readsGlobalMember(ctx, parent.Parent.Expression(), "Promise", method) {
      return true
    }
  }
  return false
}

// unicornValueParent returns the node that receives promise, past parentheses
// and past each `?:`, `&&`, `||` and `??` that may give it as its value.
func unicornValueParent(promise *shimast.Node) *shimast.Node {
  for child, parent := promise, promise.Parent; ; child, parent = parent, parent.Parent {
    switch parent.Kind {
    case shimast.KindParenthesizedExpression:
      continue
    case shimast.KindConditionalExpression:
      if parent.AsConditionalExpression().Condition != child {
        continue
      }
    case shimast.KindBinaryExpression:
      switch binary := parent.AsBinaryExpression(); binary.OperatorToken.Kind {
      case shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
        continue
      case shimast.KindAmpersandAmpersandToken:
        if binary.Right == child {
          continue
        }
      }
    }
    return parent
  }
}

// unicornNamesAsyncFunction reports whether name reads an async function that
// the file declares by a declaration or as the value of a constant.
func unicornNamesAsyncFunction(ctx *Context, name *shimast.Node) bool {
  binding := lexicalScopesOf(ctx, name).bindingOf(name)
  if binding == nil {
    return false
  }
  declaration := binding.declaration
  if declaration.Kind == shimast.KindVariableDeclaration {
    if declaration.Name() != binding.name || declaration.Parent.Flags&shimast.NodeFlagsConst == 0 {
      return false
    }
    declaration = stripParens(declaration.Initializer())
  }
  return isPlainAsyncFunction(declaration)
}

// isPlainAsyncFunction reports whether node is an async function whose call
// returns a promise, not a generator.
func isPlainAsyncFunction(node *shimast.Node) bool {
  return isFunctionLikeKind(node) && hasAsyncModifier(node) && !isGeneratorFunction(node)
}

func init() {
  Register(unicornPreferTopLevelAwait{})
}
