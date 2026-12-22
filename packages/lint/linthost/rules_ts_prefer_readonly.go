package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// preferReadonly suggests readonly for private fields and parameter properties
// that no code of their source file writes after construction. A field without
// an initializer is reported once its constructor assigns it. The Checker
// distinguishes aliases and equally named members of other classes; reflective
// or any-typed writes are outside this source analysis. No automatic edit is
// offered.
type preferReadonly struct{}

func (preferReadonly) Name() string           { return "typescript/prefer-readonly" }
func (preferReadonly) NeedsTypeChecker() bool { return true }
func (preferReadonly) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPropertyDeclaration, shimast.KindParameter}
}
func (preferReadonly) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil || ctx.File == nil {
    return
  }
  // No accessor field can be readonly.
  if preferReadonlyClassOf(node) == nil || !preferReadonlyIsPrivate(node) ||
    hasModifier(node, shimast.KindReadonlyKeyword) || hasModifier(node, shimast.KindAccessorKeyword) {
    return
  }
  write := preferReadonlyWrittenFields(ctx)[node]
  if write == preferReadonlyWrittenLater {
    return
  }
  if node.Kind == shimast.KindPropertyDeclaration {
    decl := node.AsPropertyDeclaration()
    if decl.Initializer == nil && write == 0 {
      return
    }
    // Without an annotation, readonly would give the field the type of its
    // initial literal, and the constructor could not assign another value.
    if decl.Initializer != nil && decl.Type == nil && write != 0 {
      return
    }
  }
  ctx.Report(node, "Private field has no resolved reassignment in this source file. Consider `readonly`.")
}

// preferReadonlyClassOf returns the class that declares a field or parameter
// property, or nil for another declaration.
func preferReadonlyClassOf(node *shimast.Node) *shimast.Node {
  class := node.Parent
  if node.Kind == shimast.KindParameter && class != nil {
    if class.Kind != shimast.KindConstructor {
      return nil
    }
    class = class.Parent
  }
  if class != nil && (class.Kind == shimast.KindClassDeclaration || class.Kind == shimast.KindClassExpression) {
    return class
  }
  return nil
}

// preferReadonlyIsPrivate accepts TypeScript and JavaScript private fields.
func preferReadonlyIsPrivate(node *shimast.Node) bool {
  if hasModifier(node, shimast.KindPrivateKeyword) {
    return true
  }
  return node.Name() != nil && node.Name().Kind == shimast.KindPrivateIdentifier
}

// preferReadonlyWritesKey separates this census from other file memo entries.
type preferReadonlyWritesKey struct{}

// preferReadonlyWrite tells when a field is written. The zero value is never.
type preferReadonlyWrite uint8

const (
  // preferReadonlyWrittenInConstructor is an assignment that readonly permits.
  preferReadonlyWrittenInConstructor preferReadonlyWrite = iota + 1
  preferReadonlyWrittenLater
)

// preferReadonlyWriteKinds adds `delete`, which writes to a field but to no name.
var preferReadonlyWriteKinds = append([]shimast.Kind{shimast.KindDeleteExpression}, writeKinds...)

// preferReadonlyWrittenFields computes one census per file walk. The Engine's
// memo ends with that walk, so changed files and later Checker instances never
// inherit old declaration identities. Nested scopes still contribute writes.
func preferReadonlyWrittenFields(ctx *Context) map[*shimast.Node]preferReadonlyWrite {
  if cached, ok := ctx.fileValue(preferReadonlyWritesKey{}); ok {
    return cached.(map[*shimast.Node]preferReadonlyWrite)
  }
  written := map[*shimast.Node]preferReadonlyWrite{}
  forEachFileNodeOf(ctx, preferReadonlyWriteKinds, func(node *shimast.Node) {
    switch node.Kind {
    case shimast.KindBinaryExpression:
      expr := node.AsBinaryExpression()
      if expr.OperatorToken != nil && isAssignmentOperator(expr.OperatorToken.Kind) && !isDestructuringDefaultAssignment(node) {
        preferReadonlyRecordTarget(ctx, expr.Left, written)
      }
    case shimast.KindPrefixUnaryExpression:
      expr := node.AsPrefixUnaryExpression()
      if expr.Operator == shimast.KindPlusPlusToken || expr.Operator == shimast.KindMinusMinusToken {
        preferReadonlyRecordTarget(ctx, expr.Operand, written)
      }
    case shimast.KindPostfixUnaryExpression:
      expr := node.AsPostfixUnaryExpression()
      if expr.Operator == shimast.KindPlusPlusToken || expr.Operator == shimast.KindMinusMinusToken {
        preferReadonlyRecordTarget(ctx, expr.Operand, written)
      }
    case shimast.KindDeleteExpression:
      preferReadonlyRecordTarget(ctx, node.AsDeleteExpression().Expression, written)
    case shimast.KindForInStatement, shimast.KindForOfStatement:
      preferReadonlyRecordTarget(ctx, node.AsForInOrOfStatement().Initializer, written)
    }
  })
  ctx.setFileValue(preferReadonlyWritesKey{}, written)
  return written
}

// preferReadonlyRecordTarget follows write positions, not property receivers or
// computed names. Thus replacing this.value writes the field, but assigning
// this.value.n only writes n. Dynamic indexed writes conservatively retain all
// resolved receiver properties instead of guessing which key will be used.
func preferReadonlyRecordTarget(ctx *Context, target *shimast.Node, written map[*shimast.Node]preferReadonlyWrite) {
  if target == nil {
    return
  }
  record := func(symbol *shimast.Symbol) {
    if symbol != nil {
      for _, decl := range shimast.SymbolDeclarationsOf(symbol) {
        if decl != nil && (decl.Kind == shimast.KindPropertyDeclaration || decl.Kind == shimast.KindParameter) {
          written[decl] = max(written[decl], preferReadonlyWriteAt(target, decl))
        }
      }
    }
  }
  switch target.Kind {
  case shimast.KindPropertyAccessExpression:
    record(ctx.Checker.GetSymbolAtLocation(target.AsPropertyAccessExpression().Name()))
  case shimast.KindElementAccessExpression:
    access := target.AsElementAccessExpression()
    receiver := ctx.Checker.GetTypeAtLocation(access.Expression)
    if receiver == nil {
      return
    }
    key := stripParens(access.ArgumentExpression)
    if key != nil && (key.Kind == shimast.KindStringLiteral || key.Kind == shimast.KindNoSubstitutionTemplateLiteral) {
      record(ctx.Checker.GetPropertyOfType(receiver, stringLiteralText(key)))
    } else {
      for _, property := range ctx.Checker.GetPropertiesOfType(receiver) {
        record(property)
      }
    }
  case shimast.KindParenthesizedExpression, shimast.KindAsExpression,
    shimast.KindTypeAssertionExpression, shimast.KindNonNullExpression,
    shimast.KindSatisfiesExpression, shimast.KindSpreadElement, shimast.KindSpreadAssignment:
    preferReadonlyRecordTarget(ctx, target.Expression(), written)
  case shimast.KindArrayLiteralExpression:
    if elements := target.AsArrayLiteralExpression().Elements; elements != nil {
      for _, element := range elements.Nodes {
        preferReadonlyRecordTarget(ctx, element, written)
      }
    }
  case shimast.KindObjectLiteralExpression:
    if properties := target.AsObjectLiteralExpression().Properties; properties != nil {
      for _, property := range properties.Nodes {
        preferReadonlyRecordTarget(ctx, property, written)
      }
    }
  case shimast.KindPropertyAssignment:
    preferReadonlyRecordTarget(ctx, target.AsPropertyAssignment().Initializer, written)
  case shimast.KindBinaryExpression:
    if expr := target.AsBinaryExpression(); expr.OperatorToken != nil && expr.OperatorToken.Kind == shimast.KindEqualsToken {
      preferReadonlyRecordTarget(ctx, expr.Left, written)
    }
  }
}

// preferReadonlyWriteAt classifies the write of the member access target to
// field. Only `this.field = …` directly in the constructor of its own class
// may stand beside readonly, and no `delete` may.
func preferReadonlyWriteAt(target, field *shimast.Node) preferReadonlyWrite {
  if stripParens(target.Expression()).Kind != shimast.KindThisKeyword || hasModifier(field, shimast.KindStaticKeyword) {
    return preferReadonlyWrittenLater
  }
  for node := target.Parent; node != nil; node = node.Parent {
    switch {
    case node.Kind == shimast.KindDeleteExpression:
      return preferReadonlyWrittenLater
    case node.Kind == shimast.KindConstructor && node.Parent == preferReadonlyClassOf(field):
      return preferReadonlyWrittenInConstructor
    case isFunctionLikeKind(node) || node.Kind == shimast.KindPropertyDeclaration || node.Kind == shimast.KindClassStaticBlockDeclaration:
      return preferReadonlyWrittenLater
    }
  }
  return preferReadonlyWrittenLater
}

func init() {
  Register(preferReadonly{})
}
