package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// staticKind is what the source alone tells about the value of an expression.
type staticKind int

const (
  // unknownKind is a value that the source does not tell.
  unknownKind staticKind = iota
  arrayKind
  // textKind is a string, or the sum of two values that may be one.
  textKind
  // plainKind is a primitive value that is no string.
  plainKind
  objectKind
)

// staticKindOf returns what kind of value node evaluates to. A constant has the
// kind of its initializer.
func staticKindOf(ctx *Context, node *shimast.Node) staticKind {
  return staticKinds{}.of(ctx, node)
}

// staticKinds remembers the kind of every expression on the way. One that is
// still being read is unknown, because constants may name each other.
type staticKinds map[*shimast.Node]staticKind

func (known staticKinds) of(ctx *Context, node *shimast.Node) staticKind {
  node = unwrapReferenceExpression(node)
  kind, seen := known[node]
  if !seen {
    known[node] = unknownKind
    kind = known.read(ctx, node)
    known[node] = kind
  }
  return kind
}

func (known staticKinds) read(ctx *Context, node *shimast.Node) staticKind {
  switch node.Kind {
  case shimast.KindArrayLiteralExpression:
    return arrayKind
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral, shimast.KindTemplateExpression, shimast.KindTypeOfExpression:
    return textKind
  case shimast.KindNumericLiteral, shimast.KindBigIntLiteral, shimast.KindTrueKeyword, shimast.KindFalseKeyword, shimast.KindNullKeyword,
    shimast.KindPrefixUnaryExpression, shimast.KindPostfixUnaryExpression, shimast.KindVoidExpression, shimast.KindDeleteExpression:
    return plainKind
  case shimast.KindRegularExpressionLiteral:
    return objectKind
  case shimast.KindObjectLiteralExpression:
    for _, property := range node.Properties() {
      // A computed key may be `Symbol.isConcatSpreadable`.
      if name := property.Name(); name == nil || name.Kind == shimast.KindComputedPropertyName {
        return unknownKind
      }
    }
    return objectKind
  case shimast.KindIdentifier:
    if initializer := constantInitializer(ctx, node); initializer != nil {
      return known.of(ctx, initializer)
    }
    if identifierText(node) == "undefined" && namesGlobal(ctx, node) {
      return plainKind
    }
  case shimast.KindConditionalExpression:
    conditional := node.AsConditionalExpression()
    return known.either(ctx, conditional.WhenTrue, conditional.WhenFalse)
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    switch operator := binary.OperatorToken.Kind; operator {
    case shimast.KindCommaToken:
      return known.of(ctx, binary.Right)
    case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
      return known.either(ctx, binary.Left, binary.Right)
    case shimast.KindPlusToken:
      if known.of(ctx, binary.Left) == plainKind && known.of(ctx, binary.Right) == plainKind {
        return plainKind
      }
      return textKind
    default:
      if !isAssignmentOperator(operator) {
        return plainKind
      }
    }
  }
  return unknownKind
}

// either returns the kind that both nodes have.
func (known staticKinds) either(ctx *Context, first, second *shimast.Node) staticKind {
  if kind := known.of(ctx, first); kind == known.of(ctx, second) {
    return kind
  }
  return unknownKind
}
