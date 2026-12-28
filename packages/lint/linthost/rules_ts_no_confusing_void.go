// typescript/no-confusing-void-expression: a call of type `void` gives nothing to
// read. A place that takes its value, as in `const a = log()`, shows that the
// author expected one, and `return log()` makes the reader look for it.
//
// The rule reads each call, tagged template and `await` whose type is `void` or
// `undefined`. It may stand as a statement and before a comma, and there also
// behind `&&`, `||` or `??` and in a branch of a ternary. Every other place is
// reported, `void log()` among them. Options accept the bodies of short arrow
// functions, the operand of `void`, and the returns of functions that promise
// `void`.
//
// The fix gives a short arrow function a block, and takes the value out of a
// `return`. It is withheld when another value may be returned, when the declared
// type of the function wants one, and when it would lose a comment.
// https://typescript-eslint.io/rules/no-confusing-void-expression
package linthost

import (
  "encoding/json"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noConfusingVoidExpression struct{ optionsRule }

type noConfusingVoidExpressionOptions struct {
  ignoreArrowShorthand         bool
  ignoreVoidOperator           bool
  ignoreVoidReturningFunctions bool
}

var noConfusingVoidExpressionOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (noConfusingVoidExpressionOptions, error) {
  options := noConfusingVoidExpressionOptions{}
  err := readRuleObject(raw, map[string]func(json.RawMessage) error{
    "ignoreArrowShorthand":         booleanOption(&options.ignoreArrowShorthand),
    "ignoreVoidOperator":           booleanOption(&options.ignoreVoidOperator),
    "ignoreVoidReturningFunctions": booleanOption(&options.ignoreVoidReturningFunctions),
  })
  return options, err
})

func (noConfusingVoidExpression) Name() string { return "typescript/no-confusing-void-expression" }
func (noConfusingVoidExpression) ValidateOptions(raw json.RawMessage) error {
  _, err := noConfusingVoidExpressionOptionsCache.get(raw)
  return err
}
func (noConfusingVoidExpression) NeedsTypeChecker() bool { return true }
func (noConfusingVoidExpression) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression, shimast.KindTaggedTemplateExpression, shimast.KindAwaitExpression}
}
func (noConfusingVoidExpression) Check(ctx *Context, node *shimast.Node) {
  options, err := noConfusingVoidExpressionOptionsCache.getForContext(ctx)
  if err != nil {
    return
  }
  place := options.placeThatReads(node)
  if place == nil || !isVoidLikeAt(ctx.Checker, node) {
    return
  }
  marked := "void " + nodeText(ctx.File, node)
  if needsParensAt(node, shimast.OperatorPrecedenceUnary) {
    marked = "(" + marked + ")"
  }
  start, end := tokenRange(ctx.File, node)
  mark := TextEdit{Pos: start, End: end, Text: marked}

  isArrow := place.Kind == shimast.KindArrowFunction
  if !isArrow && place.Kind != shimast.KindReturnStatement {
    if options.ignoreVoidOperator {
      ctx.ReportSuggestion(node, "Void expressions used inside another expression must be moved to its own statement or marked explicitly with the `void` operator.",
        "Mark with an explicit `void` operator.", mark)
    } else {
      ctx.Report(node, "Placing a void expression inside another expression is forbidden. Move it to its own statement instead.")
    }
    return
  }
  function := place
  if !isArrow {
    function = nearestFunctionLike(place)
  }
  if options.ignoreVoidReturningFunctions && function != nil && promisesVoid(ctx.Checker, function) {
    return
  }
  switch {
  case isArrow && options.ignoreVoidOperator:
    ctx.ReportFix(node, "Void expressions returned from an arrow function shorthand must be marked explicitly with the `void` operator.", mark)
  case isArrow:
    ctx.ReportFix(node, "Returning a void expression from an arrow function shorthand is forbidden. Please add braces to the arrow function.",
      voidArrowWithBlock(ctx, place)...)
  case options.ignoreVoidOperator:
    ctx.ReportFix(node, "Void expressions returned from a function must be marked explicitly with the `void` operator.", mark)
  case isLastStatementOfFunction(place):
    ctx.ReportFix(node, "Returning a void expression from a function is forbidden. Please remove the `return` statement.",
      voidReturnTakenApart(ctx, place, function, true)...)
  default:
    ctx.ReportFix(node, "Returning a void expression from a function is forbidden. Please move it before the `return` statement.",
      voidReturnTakenApart(ctx, place, function, false)...)
  }
}

// placeThatReads returns the ancestor that takes the value of node, or nil when
// none does.
func (options noConfusingVoidExpressionOptions) placeThatReads(node *shimast.Node) *shimast.Node {
  for {
    operand := skipParents(node)
    parent := operand.Parent
    switch parent.Kind {
    case shimast.KindExpressionStatement:
      return nil
    case shimast.KindArrowFunction:
      if options.ignoreArrowShorthand {
        return nil
      }
      return parent
    case shimast.KindVoidExpression:
      if options.ignoreVoidOperator {
        return nil
      }
      return parent
    case shimast.KindConditionalExpression:
      if parent.AsConditionalExpression().Condition == operand {
        return parent
      }
    case shimast.KindBinaryExpression:
      binary := parent.AsBinaryExpression()
      switch binary.OperatorToken.Kind {
      case shimast.KindCommaToken:
        // `b` stands before a comma in `a, b, c`, which is `(a, b), c` here.
        if binary.Left == operand || isCommaBefore(parent) {
          return nil
        }
        return parent
      case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
        if binary.Left == operand {
          return parent
        }
      default:
        return parent
      }
    default:
      return parent
    }
    node = parent
  }
}

// isCommaBefore reports whether node, without parentheses of its own, is the
// left side of a comma.
func isCommaBefore(node *shimast.Node) bool {
  if node.Parent.Kind != shimast.KindBinaryExpression {
    return false
  }
  binary := node.Parent.AsBinaryExpression()
  return binary.OperatorToken.Kind == shimast.KindCommaToken && binary.Left == node
}

// isVoidLikeAt reports whether the type of node, or what constrains it, is
// `void` or `undefined`.
func isVoidLikeAt(checker *shimchecker.Checker, node *shimast.Node) bool {
  t := checker.GetTypeAtLocation(node)
  if t == nil {
    return false
  }
  if constraint := checker.GetBaseConstraintOfType(t); constraint != nil {
    t = constraint
  }
  return isVoidLike(t)
}

func isVoidLike(t *shimchecker.Type) bool {
  return t.Flags()&(shimchecker.TypeFlagsVoid|shimchecker.TypeFlagsUndefined) != 0
}

// holdsVoid reports whether t is `void` or a union with it.
func holdsVoid(t *shimchecker.Type) bool {
  return slices.ContainsFunc(promiseUnionParts(t), func(part *shimchecker.Type) bool {
    return part.Flags()&shimchecker.TypeFlagsVoid != 0
  })
}

// promisesVoid reports whether function says that it returns `void`, by its
// declared type or by the type that its place expects.
func promisesVoid(checker *shimchecker.Checker, function *shimast.Node) bool {
  if function.Type() != nil {
    return holdsVoid(checker.GetTypeFromTypeNode(function.Type()))
  }
  if function.Kind != shimast.KindArrowFunction && function.Kind != shimast.KindFunctionExpression {
    return false
  }
  return slices.ContainsFunc(promiseUnionParts(checker.GetContextualType(function, 0)), func(part *shimchecker.Type) bool {
    return slices.ContainsFunc(checker.GetSignaturesOfType(part, shimchecker.SignatureKindCall), func(signature *shimchecker.Signature) bool {
      return holdsVoid(checker.GetReturnTypeOfSignature(signature))
    })
  })
}

// allowsEmptyReturn reports whether function may return nothing. The code
// outside a function may.
func allowsEmptyReturn(checker *shimchecker.Checker, function *shimast.Node) bool {
  if function == nil || function.Type() == nil {
    return true
  }
  declared := checker.GetTypeFromTypeNode(function.Type())
  if function.ModifierFlags()&shimast.ModifierFlagsAsync != 0 {
    declared = noUnsafeReturnAwaitedType(checker, declared)
  }
  return slices.ContainsFunc(promiseUnionParts(declared), func(part *shimchecker.Type) bool {
    return isVoidLike(part) || part.Flags()&shimchecker.TypeFlagsAny != 0
  })
}

// isLastStatementOfFunction reports whether statement ends the body of a
// function.
func isLastStatementOfFunction(statement *shimast.Node) bool {
  block := statement.Parent
  if block.Kind != shimast.KindBlock || !isFunctionLikeKind(block.Parent) {
    return false
  }
  statements := block.Statements()
  return statements[len(statements)-1] == statement
}

// voidStatementText returns the text of value as a statement, and false when it
// cannot begin one.
func voidStatementText(ctx *Context, value *shimast.Node) (string, bool) {
  text := nodeText(ctx.File, value)
  if strings.HasPrefix(text, "{") {
    return "", false
  }
  for _, word := range []string{"function", "async function", "class", "let"} {
    if rest, ok := strings.CutPrefix(text, word); ok && (rest == "" || !isIdentifierPart(rest[0])) {
      return "", false
    }
  }
  return text + ";", true
}

// voidArrowWithBlock returns the edit that puts the body of a short arrow
// function into a block, or nil.
func voidArrowWithBlock(ctx *Context, arrow *shimast.Node) []TextEdit {
  body, source := stripParens(arrow.Body()), ctx.File.Text()
  text, ok := voidStatementText(ctx, body)
  if !ok || touchesSyntaxError(ctx.File, arrow) || !isVoidLikeAt(ctx.Checker, body) || !allowsEmptyReturn(ctx.Checker, arrow) {
    return nil
  }
  open := arrow.AsArrowFunction().EqualsGreaterThanToken.End()
  start, end := tokenRange(ctx.File, body)
  if hasCommentBetween(source, open, start) || hasCommentBetween(source, end, arrow.End()) {
    return nil
  }
  return []TextEdit{{Pos: open, End: arrow.End(), Text: " { " + text + " }"}}
}

// voidReturnTakenApart returns the edit that writes the value of a `return` as a
// statement, with an empty `return` behind it unless the function ends there, or
// nil.
func voidReturnTakenApart(ctx *Context, statement, function *shimast.Node, isLast bool) []TextEdit {
  value, source := stripParens(statement.Expression()), ctx.File.Text()
  text, ok := voidStatementText(ctx, value)
  if !ok || touchesSyntaxError(ctx.File, statement) || !isVoidLikeAt(ctx.Checker, value) || !allowsEmptyReturn(ctx.Checker, function) {
    return nil
  }
  start, end := tokenRange(ctx.File, statement)
  valueStart, valueEnd := tokenRange(ctx.File, value)
  if hasCommentBetween(source, start, valueStart) || hasCommentBetween(source, valueEnd, end) {
    return nil
  }
  if !isLast {
    text += " return;"
  }
  switch {
  case statement.Parent.Kind != shimast.KindBlock:
    text = "{ " + text + " }"
  case strings.IndexByte("([`", text[0]) >= 0:
    text = statementGuard(source, statement) + text
  }
  return []TextEdit{{Pos: start, End: end, Text: text}}
}

func init() {
  Register(noConfusingVoidExpression{})
}
