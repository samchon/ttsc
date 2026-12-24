// unicorn/no-null: the bare `null` literal is treated as a code smell —
// the rule's policy is that `undefined` is the single absent-value token
// in user code, so the codebase converges on one convention.
//
// Some interfaces ask for `null`, and those calls are allowed:
// `Object.create(null)`, `useRef(null)` and `insertBefore(node, null)`. So is a
// strict comparison, which only answers what another value is, unless
// `checkStrictEquality` is true. The `null` type is no value.
//
// There is no fixer in this pass — the diagnostic alone is the contract.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-null.md
package linthost

import (
  "encoding/json"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornNoNull struct{ optionsRule }

type unicornNoNullOptions struct {
  CheckStrictEquality bool `json:"checkStrictEquality"`
}

var unicornNoNullOptionsCache = newJSONOptionsCache[unicornNoNullOptions](nil)

func (unicornNoNull) Name() string           { return "unicorn/no-null" }
func (unicornNoNull) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindNullKeyword} }
func (unicornNoNull) ValidateOptions(raw json.RawMessage) error {
  _, err := unicornNoNullOptionsCache.get(raw)
  return err
}
func (unicornNoNull) Check(ctx *Context, node *shimast.Node) {
  value := node
  for value.Parent.Kind == shimast.KindParenthesizedExpression {
    value = value.Parent
  }
  switch value.Parent.Kind {
  case shimast.KindLiteralType:
    return
  case shimast.KindBinaryExpression:
    switch value.Parent.AsBinaryExpression().OperatorToken.Kind {
    case shimast.KindEqualsEqualsEqualsToken, shimast.KindExclamationEqualsEqualsToken:
      if options, _ := unicornNoNullOptionsCache.getForContext(ctx); !options.CheckStrictEquality {
        return
      }
    }
  case shimast.KindCallExpression:
    if unicornCallAsksForNull(ctx, value.Parent, value) {
      return
    }
  }
  ctx.Report(node, "Use `undefined` instead of `null`.")
}

// unicornCallAsksForNull reports whether argument is one that the called
// function defines as `null`.
func unicornCallAsksForNull(ctx *Context, call, argument *shimast.Node) bool {
  arguments := call.Arguments()
  callee := stripParens(call.Expression())
  name := identifierText(callee)
  if member, ok := referenceMemberParts(callee); ok && member.staticKey != nil {
    name = *member.staticKey
  }
  switch name {
  case "create":
    return arguments[0] == argument && len(arguments) <= 2 && readsGlobalMember(ctx, callee, "Object", "create")
  case "useRef":
    return len(arguments) == 1
  case "insertBefore":
    return len(arguments) == 2 && arguments[1] == argument && callee.Kind != shimast.KindIdentifier
  }
  return false
}

func init() {
  Register(unicornNoNull{})
}
