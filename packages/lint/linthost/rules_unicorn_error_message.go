// unicorn/error-message: a `new Error()` (or any built-in Error subclass)
// without a message string strips the most valuable diagnostic from the
// stack trace. The error type alone tells readers nothing about WHY the
// throw site fired; the rule requires every Error construction to carry
// a non-empty message.
//
// AST-only: visit each `new Error(...)` and `Error(...)`, match the callee
// against the built-in Error allowlist, then inspect the message argument:
// the second one of `AggregateError`, whose first holds the errors, and the
// first one of every other. A missing message fires, and so does an empty
// string literal (`new Error("")`). A dynamic message and a spread before it
// are out of scope because the rule cannot prove what they hold.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/error-message.md
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

var unicornErrorMessageBuiltinNames = map[string]struct{}{
  "Error":          {},
  "TypeError":      {},
  "RangeError":     {},
  "SyntaxError":    {},
  "ReferenceError": {},
  "EvalError":      {},
  "URIError":       {},
  "AggregateError": {},
}

type unicornErrorMessage struct{}

func (unicornErrorMessage) Name() string { return "unicorn/error-message" }
func (unicornErrorMessage) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNewExpression, shimast.KindCallExpression}
}
func (unicornErrorMessage) Check(ctx *Context, node *shimast.Node) {
  name := globalNameIn(ctx, node.Expression(), unicornErrorMessageBuiltinNames)
  if name == "" {
    return
  }
  index := 0
  if name == "AggregateError" {
    index = 1
  }
  // `new Error` has no argument list at all.
  arguments := node.Arguments()
  if slices.ContainsFunc(arguments[:min(index+1, len(arguments))], func(argument *shimast.Node) bool {
    return argument.Kind == shimast.KindSpreadElement
  }) {
    return
  }
  if index < len(arguments) {
    message := stripParens(arguments[index])
    if !isStringLikeLiteral(message) || stringLiteralText(message) != "" {
      return
    }
  }
  ctx.Report(node, "Pass an error message to the `Error` constructor.")
}

func init() {
  Register(unicornErrorMessage{})
}
