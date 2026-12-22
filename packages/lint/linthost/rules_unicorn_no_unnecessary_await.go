// unicorn/no-unnecessary-await: `await` on a value that cannot be a promise only
// adds a scheduling boundary, and often stands where a promise was meant, as in
// `await [a, b]`.
//
// The rule reads the syntax of the operand. Literals, functions, classes, JSX,
// the results of operators and of another `await` are no promises. An object
// literal counts only while all its names are known and none is `then` or
// `__proto__`, since it could be a thenable otherwise. Names and calls are left
// alone, and so are assignments and logical expressions, whose value is that of
// an operand. Removing the `await` can change the order of tasks, so the rule
// offers no fix.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-unnecessary-await.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoUnnecessaryAwait struct{}

func (unicornNoUnnecessaryAwait) Name() string { return "unicorn/no-unnecessary-await" }
func (unicornNoUnnecessaryAwait) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindAwaitExpression}
}
func (unicornNoUnnecessaryAwait) Check(ctx *Context, node *shimast.Node) {
  if unicornIsNoPromise(node.AsAwaitExpression().Expression) {
    ctx.Report(node, "Don't `await` a non-thenable expression.")
  }
}

// unicornIsNoPromise reports whether the syntax of node rules out a thenable.
func unicornIsNoPromise(node *shimast.Node) bool {
  node = stripParens(node)
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindStringLiteral,
    shimast.KindNumericLiteral,
    shimast.KindBigIntLiteral,
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindTemplateExpression,
    shimast.KindRegularExpressionLiteral,
    shimast.KindTrueKeyword,
    shimast.KindFalseKeyword,
    shimast.KindNullKeyword,
    shimast.KindArrayLiteralExpression,
    shimast.KindArrowFunction,
    shimast.KindFunctionExpression,
    shimast.KindClassExpression,
    shimast.KindAwaitExpression,
    shimast.KindPrefixUnaryExpression,
    shimast.KindPostfixUnaryExpression,
    shimast.KindTypeOfExpression,
    shimast.KindVoidExpression,
    shimast.KindDeleteExpression,
    shimast.KindJsxElement,
    shimast.KindJsxSelfClosingElement,
    shimast.KindJsxFragment:
    return true
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    switch operator := binary.OperatorToken.Kind; operator {
    case shimast.KindCommaToken:
      return unicornIsNoPromise(binary.Right)
    case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
      return false
    default:
      return !isAssignmentOperator(operator)
    }
  case shimast.KindObjectLiteralExpression:
    return unicornAwaitObjectHasKnownPlainProperties(node)
  }
  return false
}

// unicornAwaitObjectHasKnownPlainProperties excludes then, prototype setters,
// spreads and computed names, which can give an object literal thenable behavior.
func unicornAwaitObjectHasKnownPlainProperties(node *shimast.Node) bool {
  object := node.AsObjectLiteralExpression()
  if object == nil || object.Properties == nil {
    return object != nil
  }
  for _, property := range object.Properties.Nodes {
    if property.Kind == shimast.KindSpreadAssignment {
      return false
    }
    name := property.Name()
    if name == nil || name.Kind == shimast.KindComputedPropertyName {
      return false
    }
    text := identifierText(name)
    if name.Kind == shimast.KindStringLiteral {
      text = stringLiteralText(name)
    }
    if text == "then" || text == "__proto__" {
      return false
    }
  }
  return true
}

func init() {
  Register(unicornNoUnnecessaryAwait{})
}
