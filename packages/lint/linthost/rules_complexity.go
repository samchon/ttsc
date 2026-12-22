// complexity: a function whose cyclomatic complexity exceeds the
// configured limit is almost always doing more than one job — every
// branching point doubles the number of paths a reader (and a test
// suite) has to keep in mind. ESLint's default is `{ max: 20 }`, which
// @ttsc/lint mirrors as the only built-in threshold (option-decoding is
// deferred). The metric starts at 1 for the function entry path and
// then adds 1 for each branching construct of its parameters and body:
//   - `if` (each `else if` parses as a nested IfStatement, so it is
//     counted by the same arm),
//   - `case` clauses inside `switch`,
//   - `catch` clauses on `try`,
//   - every loop,
//   - ternary (`?:`) expressions,
//   - short-circuit operators `&&`, `||`, `??` and their assignments,
//   - optional chains (`?.`),
//   - default values of parameters and patterns.
//
// Nested function-likes start their own complexity counter and are
// visited independently, so an inner closure's branches do not
// inflate the outer function's score. Field initializers and static
// blocks are functions of their own as well. The decorators and the
// computed name of a nested member run in the code around it.
// https://eslint.org/docs/latest/rules/complexity
package linthost

import (
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// complexityLimit is the cyclomatic-complexity ceiling. Above this
// value the rule fires. Mirrors the ESLint default of 20.
const complexityLimit = 20

type complexity struct{}

func (complexity) Name() string { return "complexity" }
func (complexity) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindMethodDeclaration,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
    shimast.KindConstructor,
    shimast.KindClassStaticBlockDeclaration,
    shimast.KindPropertyDeclaration,
  }
}
func (complexity) Check(ctx *Context, node *shimast.Node) {
  if node == nil {
    return
  }
  score := 1
  var walk func(*shimast.Node) bool
  walk = func(child *shimast.Node) bool {
    if isFunctionLikeKind(child) || child.Kind == shimast.KindClassStaticBlockDeclaration ||
      child.Kind == shimast.KindPropertyDeclaration {
      forEachOuterPart(child, walk)
      return false
    }
    if addsPath(child) {
      score++
    }
    child.ForEachChild(walk)
    return false
  }
  subject := "Function"
  switch node.Kind {
  case shimast.KindClassStaticBlockDeclaration:
    subject = "Class static block"
    node.ForEachChild(walk)
  case shimast.KindPropertyDeclaration:
    if node = node.Initializer(); node == nil {
      return
    }
    subject = "Class field initializer"
    walk(node)
  default:
    if node.Body() == nil {
      return
    }
    for _, parameter := range node.Parameters() {
      walk(parameter)
    }
    walk(node.Body())
  }
  if score > complexityLimit {
    ctx.Report(node, fmt.Sprintf("%s has a complexity of %d. Maximum allowed is %d.", subject, score, complexityLimit))
  }
}

// forEachOuterPart visits what the code around a function or a class member
// evaluates of it: its decorators and its computed name.
func forEachOuterPart(node *shimast.Node, visit func(*shimast.Node) bool) {
  for _, decorator := range node.Decorators() {
    visit(decorator)
  }
  if name := node.Name(); name != nil && name.Kind == shimast.KindComputedPropertyName {
    visit(name)
  }
}

// addsPath reports whether node is a construct after which control can take one
// more path.
func addsPath(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindIfStatement,
    shimast.KindCaseClause,
    shimast.KindCatchClause,
    shimast.KindConditionalExpression,
    shimast.KindForStatement,
    shimast.KindForInStatement,
    shimast.KindForOfStatement,
    shimast.KindWhileStatement,
    shimast.KindDoStatement:
    return true
  case shimast.KindParameter:
    return node.AsParameterDeclaration().Initializer != nil
  case shimast.KindBindingElement:
    return node.AsBindingElement().Initializer != nil
  case shimast.KindShorthandPropertyAssignment:
    return node.AsShorthandPropertyAssignment().ObjectAssignmentInitializer != nil
  case shimast.KindPropertyAccessExpression:
    return node.AsPropertyAccessExpression().QuestionDotToken != nil
  case shimast.KindElementAccessExpression:
    return node.AsElementAccessExpression().QuestionDotToken != nil
  case shimast.KindCallExpression:
    return node.AsCallExpression().QuestionDotToken != nil
  case shimast.KindBinaryExpression:
    switch node.AsBinaryExpression().OperatorToken.Kind {
    case shimast.KindAmpersandAmpersandToken,
      shimast.KindBarBarToken,
      shimast.KindQuestionQuestionToken,
      shimast.KindAmpersandAmpersandEqualsToken,
      shimast.KindBarBarEqualsToken,
      shimast.KindQuestionQuestionEqualsToken:
      return true
    case shimast.KindEqualsToken:
      return isDestructuringDefaultAssignment(node)
    }
  }
  return false
}

func init() {
  Register(complexity{})
}
