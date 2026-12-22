// unicorn/no-array-reduce: `Array#reduce` and `Array#reduceRight` collapse
// an iteration into a single callback that has to encode both the
// accumulator state and the per-element step, which routinely produces
// less-readable code than an explicit loop. The rule pushes authors
// toward `for…of` so the state and the step live on separate lines.
//
// A callback that is one operation, such as `(a, b) => a + b`, hides nothing.
// It is allowed unless `allowSimpleOperations` is false. The receiver is not
// type-checked, so a call counts by its arguments: one or two of them, the
// first of which can be a function. `[].reduce.call(…)` and
// `Array.prototype.reduce.apply(…)` count as well.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-array-reduce.md
package linthost

import (
  "encoding/json"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornNoArrayReduce struct{ optionsRule }

type unicornNoArrayReduceOptions struct {
  AllowSimpleOperations bool `json:"allowSimpleOperations"`
}

var unicornNoArrayReduceOptionsCache = newJSONOptionsCache(func() unicornNoArrayReduceOptions {
  return unicornNoArrayReduceOptions{AllowSimpleOperations: true}
})

func (unicornNoArrayReduce) Name() string { return "unicorn/no-array-reduce" }
func (unicornNoArrayReduce) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornNoArrayReduce) ValidateOptions(raw json.RawMessage) error {
  _, err := unicornNoArrayReduceOptionsCache.get(raw)
  return err
}
func (unicornNoArrayReduce) Check(ctx *Context, node *shimast.Node) {
  method, callback := unicornReduceCall(ctx, node)
  if method == "" {
    return
  }
  if options, _ := unicornNoArrayReduceOptionsCache.getForContext(ctx); options.AllowSimpleOperations && unicornIsSimpleOperation(callback) {
    return
  }
  ctx.Report(node, "Avoid `Array#"+method+"()` — use an explicit loop or `for…of` instead.")
}

// unicornReduceCall returns the reducing method that a call runs and the
// callback, or "". `apply` hides its callback in an array, so that one is nil.
func unicornReduceCall(ctx *Context, node *shimast.Node) (string, *shimast.Node) {
  callee, ok := referenceMemberParts(stripParens(node.Expression()))
  if !ok || callee.staticKey == nil || callee.private {
    return "", nil
  }
  arguments := node.Arguments()
  switch method := *callee.staticKey; method {
  case "reduce", "reduceRight":
    if len(arguments) == 0 || len(arguments) > 2 || unicornIsNoFunction(arguments[0]) {
      return "", nil
    }
    return method, stripParens(arguments[0])
  case "call", "apply":
    borrowed, ok := referenceMemberParts(stripParens(callee.object))
    if !ok || borrowed.staticKey == nil || *borrowed.staticKey != "reduce" && *borrowed.staticKey != "reduceRight" {
      return "", nil
    }
    owner := stripParens(borrowed.object)
    if !readsGlobalMember(ctx, owner, "Array", "prototype") &&
      (owner.Kind != shimast.KindArrayLiteralExpression || len(owner.Elements()) != 0) {
      return "", nil
    }
    if method == "call" && len(arguments) > 1 {
      return *borrowed.staticKey, stripParens(arguments[1])
    }
    return *borrowed.staticKey, nil
  }
  return "", nil
}

// unicornIsNoFunction reports whether an argument is certainly no callback.
func unicornIsNoFunction(argument *shimast.Node) bool {
  argument = stripParens(argument)
  switch argument.Kind {
  case shimast.KindSpreadElement, shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral, shimast.KindTemplateExpression,
    shimast.KindNumericLiteral, shimast.KindBigIntLiteral, shimast.KindRegularExpressionLiteral,
    shimast.KindNullKeyword, shimast.KindTrueKeyword, shimast.KindFalseKeyword,
    shimast.KindArrayLiteralExpression, shimast.KindObjectLiteralExpression, shimast.KindClassExpression,
    shimast.KindPrefixUnaryExpression, shimast.KindPostfixUnaryExpression,
    shimast.KindTypeOfExpression, shimast.KindVoidExpression, shimast.KindDeleteExpression:
    return true
  }
  return identifierText(argument) == "undefined"
}

// unicornIsSimpleOperation reports whether callback does nothing but return one
// arithmetic, comparing or bitwise operation.
func unicornIsSimpleOperation(callback *shimast.Node) bool {
  if callback == nil || callback.Kind != shimast.KindArrowFunction && callback.Kind != shimast.KindFunctionExpression {
    return false
  }
  result := stripParens(callback.Body())
  if result != nil && result.Kind == shimast.KindBlock {
    statements := result.Statements()
    if len(statements) != 1 || statements[0].Kind != shimast.KindReturnStatement {
      return false
    }
    result = stripParens(statements[0].Expression())
  }
  if result == nil || result.Kind != shimast.KindBinaryExpression {
    return false
  }
  switch operator := result.AsBinaryExpression().OperatorToken.Kind; operator {
  case shimast.KindCommaToken, shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
    return false
  default:
    return !isAssignmentOperator(operator)
  }
}

func init() {
  Register(unicornNoArrayReduce{})
}
