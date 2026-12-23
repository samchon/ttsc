// unicorn/prefer-type-error: a guard whose condition is a runtime type check
// throws to signal "wrong type", not "wrong value". JavaScript's `TypeError`
// exists for that distinction, and tooling treats the two classes differently.
//
// AST-only: visit every `IfStatement` whose branch does nothing but throw a
// `new Error(…)`. The condition must be a type check: `typeof x`, `x instanceof
// Y`, a call of a method that names one such as `isArray`, an operation on a
// check, or checks alone joined by `&&`, `||` or `??`. A comparison of `typeof
// x` with `"undefined"` asks whether a name exists, and `instanceof` an error
// class asks what failed. Fire on the throw.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-type-error.md
package linthost

import (
  "regexp"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// unicornTypeCheckMethods are the methods that check the type of an argument,
// whatever library they belong to.
var unicornTypeCheckMethods = map[string]bool{
  "isArguments":       true,
  "isArray":           true,
  "isArrayBuffer":     true,
  "isArrayLike":       true,
  "isArrayLikeObject": true,
  "isBigInt":          true,
  "isBoolean":         true,
  "isBuffer":          true,
  "isDate":            true,
  "isElement":         true,
  "isError":           true,
  "isFinite":          true,
  "isFunction":        true,
  "isInteger":         true,
  "isLength":          true,
  "isMap":             true,
  "isNaN":             true,
  "isNative":          true,
  "isNil":             true,
  "isNull":            true,
  "isNumber":          true,
  "isObject":          true,
  "isObjectLike":      true,
  "isPlainObject":     true,
  "isPrototypeOf":     true,
  "isRegExp":          true,
  "isSafeInteger":     true,
  "isSet":             true,
  "isString":          true,
  "isSymbol":          true,
  "isTypedArray":      true,
  "isUndefined":       true,
  "isView":            true,
  "isWeakMap":         true,
  "isWeakSet":         true,
  "isWindow":          true,
  "isXMLDoc":          true,
}

var unicornErrorClassName = regexp.MustCompile(`^(?:[A-Z][\da-z]*)*Error$`)

type unicornPreferTypeError struct{}

func (unicornPreferTypeError) Name() string { return "unicorn/prefer-type-error" }
func (unicornPreferTypeError) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindIfStatement}
}
func (unicornPreferTypeError) Check(ctx *Context, node *shimast.Node) {
  statement := node.AsIfStatement()
  throw := onlyStatementOf(statement.ThenStatement)
  if throw == nil || throw.Kind != shimast.KindThrowStatement {
    return
  }
  thrown := stripParens(throw.Expression())
  if thrown.Kind != shimast.KindNewExpression || readsGlobal(ctx, thrown.Expression(), "Error") == "" ||
    !unicornIsTypeCheck(statement.Expression) {
    return
  }
  ctx.Report(throw, "Throw `TypeError` (not `Error`) when the surrounding check is a runtime type check.")
}

// unicornIsTypeCheck reports whether the condition asks for the type of a value.
func unicornIsTypeCheck(condition *shimast.Node) bool {
  condition = stripParens(condition)
  switch condition.Kind {
  case shimast.KindTypeOfExpression:
    return true
  case shimast.KindPrefixUnaryExpression:
    negation := condition.AsPrefixUnaryExpression()
    return negation.Operator == shimast.KindExclamationToken && unicornIsTypeCheck(negation.Operand)
  case shimast.KindCallExpression:
    return len(condition.Arguments()) != 0 && unicornNamesTypeCheck(stripParens(condition.Expression()))
  case shimast.KindBinaryExpression:
    operation := condition.AsBinaryExpression()
    left, right := stripParens(operation.Left), stripParens(operation.Right)
    operator := operation.OperatorToken.Kind
    switch operator {
    case shimast.KindInstanceOfKeyword:
      return !unicornNamesErrorClass(right)
    case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
      return unicornIsTypeCheck(left) && unicornIsTypeCheck(right)
    case shimast.KindCommaToken:
      return false
    case shimast.KindEqualsEqualsEqualsToken,
      shimast.KindEqualsEqualsToken,
      shimast.KindExclamationEqualsEqualsToken,
      shimast.KindExclamationEqualsToken:
      if left.Kind == shimast.KindTypeOfExpression && stringLiteralText(right) == "undefined" ||
        right.Kind == shimast.KindTypeOfExpression && stringLiteralText(left) == "undefined" {
        return false
      }
    }
    return !isAssignmentOperator(operator) && (unicornIsTypeCheck(left) || unicornIsTypeCheck(right))
  }
  return false
}

// unicornNamesTypeCheck reports whether callee names a type check: `isNaN`,
// `isFinite`, or a member chain with a listed method, as `_.isString` and
// `Array.isArray.call`.
func unicornNamesTypeCheck(callee *shimast.Node) bool {
  if name := identifierText(callee); name != "" {
    return name == "isNaN" || name == "isFinite"
  }
  for {
    member, ok := referenceMemberParts(callee)
    if !ok {
      return false
    }
    if member.staticKey != nil && !member.private && unicornTypeCheckMethods[*member.staticKey] {
      return true
    }
    callee = stripParens(member.object)
  }
}

// unicornNamesErrorClass reports whether class is named as error classes are.
func unicornNamesErrorClass(class *shimast.Node) bool {
  if member, ok := referenceMemberParts(class); ok {
    return member.staticKey != nil && !member.private && !member.optional && unicornErrorClassName.MatchString(*member.staticKey)
  }
  return unicornErrorClassName.MatchString(identifierText(class))
}

func init() {
  Register(unicornPreferTypeError{})
}
