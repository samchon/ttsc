// typescript/no-misused-promises rejects thenables used as booleans and
// Promise-returning functions supplied to contracts that discard their
// return value. Every void-return check is driven by the Checker's resolved
// types; callback syntax and callee spelling are never used as substitutes
// for the destination contract.
package linthost

import (
  "encoding/json"
  "errors"
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noMisusedPromises struct{ optionsRule }

type noMisusedPromisesRawOptions struct {
  ChecksConditionals *bool           `json:"checksConditionals"`
  ChecksSpreads      *bool           `json:"checksSpreads"`
  ChecksVoidReturn   json.RawMessage `json:"checksVoidReturn"`
}

type noMisusedPromisesVoidOptions struct {
  Arguments        *bool `json:"arguments"`
  Attributes       *bool `json:"attributes"`
  InheritedMethods *bool `json:"inheritedMethods"`
  Properties       *bool `json:"properties"`
  Returns          *bool `json:"returns"`
  Variables        *bool `json:"variables"`
}

type noMisusedPromisesOptions struct {
  checksConditionals bool
  checksSpreads      bool
  arguments          bool
  attributes         bool
  inheritedMethods   bool
  properties         bool
  returns            bool
  variables          bool
}

func init() { Register(noMisusedPromises{}) }

func (noMisusedPromises) ValidateOptions(raw json.RawMessage) error {
  return noMisusedPromisesOptionsCache.validate(raw)
}

func (noMisusedPromises) Name() string { return "typescript/no-misused-promises" }
func (noMisusedPromises) NeedsTypeChecker() bool {
  return true
}
func (noMisusedPromises) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindIfStatement,
    shimast.KindWhileStatement,
    shimast.KindDoStatement,
    shimast.KindForStatement,
    shimast.KindConditionalExpression,
    shimast.KindPrefixUnaryExpression,
    shimast.KindBinaryExpression,
    shimast.KindCallExpression,
    shimast.KindNewExpression,
    shimast.KindSpreadAssignment,
    shimast.KindVariableDeclaration,
    shimast.KindPropertyAssignment,
    shimast.KindShorthandPropertyAssignment,
    shimast.KindMethodDeclaration,
    shimast.KindReturnStatement,
    shimast.KindJsxAttribute,
    shimast.KindClassDeclaration,
    shimast.KindClassExpression,
    shimast.KindInterfaceDeclaration,
  }
}

func (noMisusedPromises) Check(ctx *Context, node *shimast.Node) {
  options := noMisusedPromisesResolveOptions(ctx)
  switch node.Kind {
  case shimast.KindIfStatement, shimast.KindWhileStatement, shimast.KindDoStatement:
    if options.checksConditionals {
      noMisusedPromisesCheckConditional(ctx, node.Expression(), true)
    }
  case shimast.KindForStatement:
    if condition := node.AsForStatement().Condition; options.checksConditionals && condition != nil {
      noMisusedPromisesCheckConditional(ctx, condition, true)
    }
  case shimast.KindConditionalExpression:
    if options.checksConditionals {
      noMisusedPromisesCheckConditional(ctx, node.AsConditionalExpression().Condition, true)
    }
  case shimast.KindPrefixUnaryExpression:
    if options.checksConditionals && !noMisusedPromisesConditionalOwnedByAncestor(node) {
      if expression := node.AsPrefixUnaryExpression(); expression.Operator == shimast.KindExclamationToken {
        noMisusedPromisesCheckConditional(ctx, expression.Operand, true)
      }
    }
  case shimast.KindBinaryExpression:
    noMisusedPromisesCheckBinary(ctx, node, options)
  case shimast.KindCallExpression, shimast.KindNewExpression:
    var predicateArgument *shimast.Node
    if options.checksConditionals {
      predicateArgument = noMisusedPromisesCheckPredicate(ctx, node)
    }
    if options.arguments {
      noMisusedPromisesCheckArguments(ctx, node, predicateArgument)
    }
  case shimast.KindSpreadAssignment:
    if options.checksSpreads {
      noMisusedPromisesCheckSpread(ctx, node)
    }
  case shimast.KindVariableDeclaration:
    if options.variables {
      noMisusedPromisesCheckVariable(ctx, node)
    }
  case shimast.KindPropertyAssignment, shimast.KindShorthandPropertyAssignment, shimast.KindMethodDeclaration:
    if options.properties {
      noMisusedPromisesCheckProperty(ctx, node)
    }
  case shimast.KindReturnStatement:
    if options.returns {
      noMisusedPromisesCheckReturn(ctx, node)
    }
  case shimast.KindJsxAttribute:
    if options.attributes {
      noMisusedPromisesCheckAttribute(ctx, node)
    }
  case shimast.KindClassDeclaration, shimast.KindClassExpression, shimast.KindInterfaceDeclaration:
    if options.inheritedMethods {
      noMisusedPromisesCheckInheritedMethods(ctx, node)
    }
  }
}

var noMisusedPromisesOptionsCache = newRuleOptionsCache(parseNoMisusedPromisesOptions)

func noMisusedPromisesResolveOptions(ctx *Context) noMisusedPromisesOptions {
  options, _ := noMisusedPromisesOptionsCache.getForContext(ctx)
  return options
}

func parseNoMisusedPromisesOptions(rawPayload json.RawMessage) (noMisusedPromisesOptions, error) {
  resolved := noMisusedPromisesOptions{
    checksConditionals: true,
    checksSpreads:      true,
    arguments:          true,
    attributes:         true,
    inheritedMethods:   true,
    properties:         true,
    returns:            true,
    variables:          true,
  }
  if len(rawPayload) == 0 {
    return resolved, nil
  }
  var raw noMisusedPromisesRawOptions
  if err := json.Unmarshal(rawPayload, &raw); err != nil {
    return resolved, err
  }
  if raw.ChecksConditionals != nil {
    resolved.checksConditionals = *raw.ChecksConditionals
  }
  if raw.ChecksSpreads != nil {
    resolved.checksSpreads = *raw.ChecksSpreads
  }
  if len(raw.ChecksVoidReturn) == 0 {
    return resolved, nil
  }
  var enabled bool
  if json.Unmarshal(raw.ChecksVoidReturn, &enabled) == nil {
    resolved.arguments = enabled
    resolved.attributes = enabled
    resolved.inheritedMethods = enabled
    resolved.properties = enabled
    resolved.returns = enabled
    resolved.variables = enabled
    return resolved, nil
  }
  var positions noMisusedPromisesVoidOptions
  if err := json.Unmarshal(raw.ChecksVoidReturn, &positions); err != nil {
    return resolved, errors.New(`option "checksVoidReturn" must be a boolean or an object of booleans`)
  }
  noMisusedPromisesSetOption(&resolved.arguments, positions.Arguments)
  noMisusedPromisesSetOption(&resolved.attributes, positions.Attributes)
  noMisusedPromisesSetOption(&resolved.inheritedMethods, positions.InheritedMethods)
  noMisusedPromisesSetOption(&resolved.properties, positions.Properties)
  noMisusedPromisesSetOption(&resolved.returns, positions.Returns)
  noMisusedPromisesSetOption(&resolved.variables, positions.Variables)
  return resolved, nil
}

func noMisusedPromisesSetOption(target *bool, configured *bool) {
  if configured != nil {
    *target = *configured
  }
}

func noMisusedPromisesCheckBinary(ctx *Context, node *shimast.Node, options noMisusedPromisesOptions) {
  expression := node.AsBinaryExpression()
  switch expression.OperatorToken.Kind {
  case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
    if options.checksConditionals && !noMisusedPromisesConditionalOwnedByAncestor(node) {
      noMisusedPromisesCheckConditional(ctx, node, false)
    }
  case shimast.KindEqualsToken:
    if options.variables &&
      noMisusedPromisesIsVoidReturningFunctionType(ctx.Checker, expression.Left, ctx.Checker.GetTypeAtLocation(expression.Left)) &&
      noMisusedPromisesReturnsThenable(ctx.Checker, expression.Right) {
      ctx.Report(expression.Right, "Promise-returning function assigned where a void return was expected.")
    }
  }
}

func noMisusedPromisesConditionalOwnedByAncestor(node *shimast.Node) bool {
  owned, _ := noMisusedPromisesConditionalContextFromAncestor(node)
  return owned
}

// noMisusedPromisesConditionalContextFromAncestor mirrors the upstream
// checked-node set without retaining state between Check calls. It reports
// whether an ancestor's recursive conditional walk reaches node and whether
// that walk is inside a test expression.
func noMisusedPromisesConditionalContextFromAncestor(node *shimast.Node) (owned bool, tests bool) {
  child, parent := node, node.Parent
  for parent.Kind == shimast.KindParenthesizedExpression {
    child, parent = parent, parent.Parent
  }
  switch parent.Kind {
  case shimast.KindPrefixUnaryExpression:
    negated := parent.AsPrefixUnaryExpression().Operator == shimast.KindExclamationToken
    return negated, negated
  case shimast.KindBinaryExpression:
    expression := parent.AsBinaryExpression()
    switch expression.OperatorToken.Kind {
    case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
      parentOwned, parentTests := noMisusedPromisesConditionalContextFromAncestor(parent)
      inTest := parentOwned && parentTests
      if expression.Left == child && expression.OperatorToken.Kind != shimast.KindQuestionQuestionToken {
        return true, inTest
      }
      return inTest, inTest
    }
  case shimast.KindConditionalExpression:
    return parent.AsConditionalExpression().Condition == child, true
  case shimast.KindIfStatement, shimast.KindWhileStatement, shimast.KindDoStatement:
    return true, true
  case shimast.KindForStatement:
    return parent.AsForStatement().Condition == child, true
  }
  return false, false
}

func noMisusedPromisesCheckConditional(ctx *Context, expression *shimast.Node, testExpression bool) {
  expression = stripParens(expression)
  if expression.Kind == shimast.KindBinaryExpression {
    binary := expression.AsBinaryExpression()
    switch binary.OperatorToken.Kind {
    case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
      if binary.OperatorToken.Kind != shimast.KindQuestionQuestionToken || testExpression {
        noMisusedPromisesCheckConditional(ctx, binary.Left, testExpression)
      }
      if testExpression {
        noMisusedPromisesCheckConditional(ctx, binary.Right, true)
      }
      return
    }
  }
  if expression.Kind == shimast.KindPrefixUnaryExpression {
    if prefix := expression.AsPrefixUnaryExpression(); prefix.Operator == shimast.KindExclamationToken {
      noMisusedPromisesCheckConditional(ctx, prefix.Operand, true)
      return
    }
  }
  if !yieldsPrimitive(expression) && noMisusedPromisesIsAlwaysThenable(ctx.Checker, expression) {
    ctx.Report(expression, "Expected a non-Promise value in a boolean conditional.")
  }
}

func noMisusedPromisesIsAlwaysThenable(checker *shimchecker.Checker, node *shimast.Node) bool {
  for _, part := range promiseUnionParts(checker.GetApparentType(checker.GetTypeAtLocation(node))) {
    if !isThenableAtLocation(checker, node, part) {
      return false
    }
  }
  return true
}

func noMisusedPromisesCheckPredicate(ctx *Context, node *shimast.Node) *shimast.Node {
  arguments := node.Arguments()
  if node.Kind != shimast.KindCallExpression || len(arguments) == 0 {
    return nil
  }
  receiver, method := noMisusedPromisesStaticMemberParts(node.Expression())
  if !noMisusedPromisesIsArrayPredicate(method) ||
    !noMisusedPromisesTypeHasNativeArray(ctx.Checker, ctx.Checker.GetTypeAtLocation(receiver)) {
    return nil
  }
  callback := arguments[0]
  if noMisusedPromisesReturnsThenable(ctx.Checker, callback) {
    ctx.Report(callback, "Expected a non-Promise value to be returned from this predicate.")
    return callback
  }
  return nil
}

func noMisusedPromisesIsArrayPredicate(method string) bool {
  switch method {
  case "every", "filter", "find", "findIndex", "findLast", "findLastIndex", "some":
    return true
  }
  return false
}

// noMisusedPromisesStaticMemberParts returns the object and the name of a
// member access, or no name when the syntax does not tell it.
func noMisusedPromisesStaticMemberParts(node *shimast.Node) (*shimast.Node, string) {
  node = stripParens(node)
  switch node.Kind {
  case shimast.KindPropertyAccessExpression:
    return node.Expression(), identifierText(node.Name())
  case shimast.KindElementAccessExpression:
    return node.Expression(), stringLiteralText(stripParens(node.AsElementAccessExpression().ArgumentExpression))
  }
  return nil, ""
}

func noMisusedPromisesTypeHasNativeArray(checker *shimchecker.Checker, valueType *shimchecker.Type) bool {
  valueType = constrainedPromiseType(checker, valueType)
  if valueType.Flags()&(shimchecker.TypeFlagsUnion|shimchecker.TypeFlagsIntersection) != 0 {
    return slices.ContainsFunc(valueType.Types(), func(part *shimchecker.Type) bool {
      return noMisusedPromisesTypeHasNativeArray(checker, part)
    })
  }
  return shimchecker.Checker_isArrayType(checker, valueType) || shimchecker.IsTupleType(valueType)
}

func noMisusedPromisesCheckArguments(ctx *Context, node, predicateArgument *shimast.Node) {
  expression, arguments, signatureKind := node.Expression(), node.Arguments(), shimchecker.SignatureKindCall
  if node.Kind == shimast.KindNewExpression {
    signatureKind = shimchecker.SignatureKindConstruct
  }
  if len(arguments) == 0 || noMisusedPromisesIsPromiseFinally(ctx.Checker, node, expression) {
    return
  }
  var calleeParts []*shimchecker.Type
  for index, argument := range arguments {
    if argument == predicateArgument || noMisusedPromisesCannotReturnThenable(ctx.Checker, argument) {
      continue
    }
    if calleeParts == nil {
      calleeParts = promiseUnionParts(ctx.Checker.GetApparentType(ctx.Checker.GetTypeAtLocation(expression)))
    }
    acceptsThenable := false
    acceptsVoid := false
    classify := func(target *shimchecker.Type) {
      if noMisusedPromisesIsThenableReturningFunctionType(ctx.Checker, node, target) {
        acceptsThenable = true
      } else if noMisusedPromisesIsVoidReturningFunctionType(ctx.Checker, node, target) {
        acceptsVoid = true
      }
    }
    for _, part := range calleeParts {
      for _, signature := range ctx.Checker.GetSignaturesOfType(part, signatureKind) {
        classify(noMisusedPromisesParameterTypeAt(ctx.Checker, expression, signature, index))
      }
    }
    // The declared signatures are authoritative. Contextual typing is only a
    // fallback for checker-instantiated positions that are not recoverable
    // from those signatures. Classifying it eagerly would mistake an inferred
    // `T = () => Promise<void>` for permission when the declaration says
    // `T extends () => void`.
    if !acceptsThenable && !acceptsVoid {
      classify(ctx.Checker.GetContextualTypeForArgumentAtIndex(node, index))
    }
    if acceptsVoid && !acceptsThenable && noMisusedPromisesReturnsThenable(ctx.Checker, argument) {
      ctx.Report(argument, "Promise returned in a function argument where a void return was expected.")
    }
  }
}

// noMisusedPromisesParameterTypeAt returns the type that signature declares for
// the argument at index, or nil when it takes no such argument.
func noMisusedPromisesParameterTypeAt(
  checker *shimchecker.Checker,
  location *shimast.Node,
  signature *shimchecker.Signature,
  index int,
) *shimchecker.Type {
  parameters := shimchecker.Signature_parameters(signature)
  last := len(parameters) - 1
  if shimchecker.Signature_hasRestParameter(signature) && index >= last {
    restType := constrainedPromiseType(
      checker,
      shimchecker.Checker_getTypeOfSymbolAtLocation(checker, parameters[last], location),
    )
    if shimchecker.IsTupleType(restType) {
      elements := checker.GetTypeArguments(restType)
      offset := index - last
      if offset >= len(elements) {
        return nil
      }
      return elements[offset]
    }
    return shimchecker.Checker_getRestTypeOfSignature(checker, signature)
  }
  if index >= len(parameters) {
    return nil
  }
  return shimchecker.Checker_getTypeOfSymbolAtLocation(checker, parameters[index], location)
}

func noMisusedPromisesIsPromiseFinally(checker *shimchecker.Checker, node, expression *shimast.Node) bool {
  if node.Kind != shimast.KindCallExpression {
    return false
  }
  receiver, method, ok := promisePropertyAccessParts(expression)
  return ok && method == "finally" && isPromiseTypedExpression(checker, checker.GetTypeAtLocation(receiver))
}

func noMisusedPromisesCheckSpread(ctx *Context, node *shimast.Node) {
  if spread := node.Expression(); noMisusedPromisesIsSometimesThenable(ctx.Checker, spread) {
    ctx.Report(spread, "Expected a non-Promise value to be spread in an object.")
  }
}

func noMisusedPromisesIsSometimesThenable(checker *shimchecker.Checker, node *shimast.Node) bool {
  parts := promiseUnionParts(checker.GetApparentType(checker.GetTypeAtLocation(node)))
  return slices.ContainsFunc(parts, func(part *shimchecker.Type) bool {
    return isThenableAtLocation(checker, node, part)
  })
}

func noMisusedPromisesCheckVariable(ctx *Context, node *shimast.Node) {
  declaration := node.AsVariableDeclaration()
  initializer := declaration.Initializer
  if initializer == nil {
    return
  }
  if noMisusedPromisesIsSyncUsingDeclaration(node) &&
    noMisusedPromisesDisposeIs(ctx.Checker, initializer, noMisusedPromisesIsThenableReturningFunctionType) {
    ctx.Report(initializer, "Synchronous disposal cannot observe a Promise returned by `Symbol.dispose`.")
    return
  }
  if declaration.Type == nil {
    return
  }
  if noMisusedPromisesDisposeIs(ctx.Checker, declaration.Name(), noMisusedPromisesIsVoidReturningFunctionType) &&
    noMisusedPromisesDisposeIs(ctx.Checker, initializer, noMisusedPromisesIsThenableReturningFunctionType) {
    ctx.Report(initializer, "Promise-returning `Symbol.dispose` assigned where synchronous disposal was expected.")
    return
  }
  if noMisusedPromisesIsVoidReturningFunctionType(ctx.Checker, initializer, ctx.Checker.GetTypeAtLocation(declaration.Name())) &&
    noMisusedPromisesReturnsThenable(ctx.Checker, initializer) {
    ctx.Report(initializer, "Promise-returning function assigned to a variable where a void return was expected.")
  }
}

// noMisusedPromisesIsSyncUsingDeclaration reports whether node is a variable of
// `using`. The parent of the variable of a `catch` clause is that clause.
func noMisusedPromisesIsSyncUsingDeclaration(node *shimast.Node) bool {
  return node.Parent.Kind == shimast.KindVariableDeclarationList &&
    shimast.GetCombinedNodeFlags(node.Parent)&shimast.NodeFlagsBlockScoped == shimast.NodeFlagsUsing
}

// noMisusedPromisesDisposeIs reports whether the value of node, or a part of
// its union type, has a `Symbol.dispose` method whose type accepts takes.
func noMisusedPromisesDisposeIs(
  checker *shimchecker.Checker,
  node *shimast.Node,
  accepts func(*shimchecker.Checker, *shimast.Node, *shimchecker.Type) bool,
) bool {
  propertyName := shimchecker.Checker_getPropertyNameForKnownSymbolName(checker, "dispose")
  parts := promiseUnionParts(checker.GetApparentType(checker.GetTypeAtLocation(node)))
  return slices.ContainsFunc(parts, func(part *shimchecker.Type) bool {
    property := checker.GetPropertyOfType(part, propertyName)
    return property != nil &&
      accepts(checker, node, shimchecker.Checker_getTypeOfSymbolAtLocation(checker, property, node))
  })
}

func noMisusedPromisesCheckProperty(ctx *Context, node *shimast.Node) {
  if node.Parent.Kind != shimast.KindObjectLiteralExpression {
    return
  }
  value := node
  switch node.Kind {
  case shimast.KindPropertyAssignment:
    value = node.AsPropertyAssignment().Initializer
  case shimast.KindShorthandPropertyAssignment:
    value = node.Name()
  case shimast.KindMethodDeclaration:
    if node.Name().Kind == shimast.KindComputedPropertyName {
      return
    }
  }
  if noMisusedPromisesCannotReturnThenable(ctx.Checker, value) {
    return
  }
  targetType := ctx.Checker.GetContextualTypeForObjectLiteralElement(node, 0)
  if noMisusedPromisesIsVoidReturningFunctionType(ctx.Checker, value, targetType) &&
    noMisusedPromisesReturnsThenable(ctx.Checker, value) {
    ctx.Report(value, "Promise-returning function provided to a property where a void return was expected.")
  }
}

func noMisusedPromisesCheckReturn(ctx *Context, node *shimast.Node) {
  value := node.Expression()
  if value == nil || noMisusedPromisesCannotReturnThenable(ctx.Checker, value) {
    return
  }
  if noMisusedPromisesIsVoidReturningFunctionType(ctx.Checker, value, ctx.Checker.GetContextualType(value, 0)) &&
    noMisusedPromisesReturnsThenable(ctx.Checker, value) {
    ctx.Report(value, "Promise-returning function returned where a void return was expected.")
  }
}

func noMisusedPromisesCheckAttribute(ctx *Context, node *shimast.Node) {
  initializer := node.AsJsxAttribute().Initializer
  if initializer == nil || initializer.Kind != shimast.KindJsxExpression {
    return
  }
  value := initializer.Expression()
  if value == nil || noMisusedPromisesCannotReturnThenable(ctx.Checker, value) {
    return
  }
  if noMisusedPromisesIsVoidReturningFunctionType(ctx.Checker, value, ctx.Checker.GetContextualTypeForJsxAttribute(node)) &&
    noMisusedPromisesReturnsThenable(ctx.Checker, value) {
    ctx.Report(value, "Promise-returning function provided to an attribute where a void return was expected.")
  }
}

func noMisusedPromisesCheckInheritedMethods(ctx *Context, node *shimast.Node) {
  heritage := noMisusedPromisesHeritage(node)
  if len(heritage) == 0 {
    return
  }
  for _, member := range containerMembers(node) {
    if member.Name() == nil || hasModifier(member, shimast.KindStaticKeyword) ||
      !noMisusedPromisesReturnsThenable(ctx.Checker, member) {
      continue
    }
    name, ok := staticPropertyName(member.Name())
    if !ok {
      continue
    }
    for _, typeNode := range heritage {
      property := ctx.Checker.GetPropertyOfType(ctx.Checker.GetTypeAtLocation(typeNode), name)
      if property == nil {
        continue
      }
      targetType := shimchecker.Checker_getTypeOfSymbolAtLocation(ctx.Checker, property, member)
      if noMisusedPromisesIsVoidReturningFunctionType(ctx.Checker, member, targetType) {
        ctx.Report(member, "Promise-returning method overrides an inherited method where a void return was expected.")
        break
      }
    }
  }
}

// noMisusedPromisesHeritage returns the types that a class or an interface
// extends and implements.
func noMisusedPromisesHeritage(node *shimast.Node) []*shimast.Node {
  var clauses *shimast.NodeList
  switch node.Kind {
  case shimast.KindClassDeclaration:
    clauses = node.AsClassDeclaration().HeritageClauses
  case shimast.KindClassExpression:
    clauses = node.AsClassExpression().HeritageClauses
  case shimast.KindInterfaceDeclaration:
    clauses = node.AsInterfaceDeclaration().HeritageClauses
  }
  if clauses == nil {
    return nil
  }
  var heritage []*shimast.Node
  for _, clause := range clauses.Nodes {
    heritage = append(heritage, clause.AsHeritageClause().Types.Nodes...)
  }
  return heritage
}

// noMisusedPromisesCannotReturnThenable reports whether node is settled without
// its flow type: its syntax makes no function, or it is a function itself, whose
// type the checker keeps. The checker follows the flow of any other expression
// again each time it is asked, so those wait until a place expects void.
func noMisusedPromisesCannotReturnThenable(checker *shimchecker.Checker, node *shimast.Node) bool {
  node = stripParens(node)
  switch node.Kind {
  case shimast.KindObjectLiteralExpression, shimast.KindArrayLiteralExpression, shimast.KindRegularExpressionLiteral:
    return true
  }
  if isFunctionLikeKind(node) {
    return !noMisusedPromisesReturnsThenable(checker, node)
  }
  return yieldsPrimitive(node)
}

func noMisusedPromisesReturnsThenable(checker *shimchecker.Checker, node *shimast.Node) bool {
  return noMisusedPromisesIsThenableReturningFunctionType(
    checker, node, checker.GetApparentType(checker.GetTypeAtLocation(stripParens(node))),
  )
}

// noMisusedPromisesIsThenableReturningFunctionType reports whether a call of
// valueType can return a thenable. A place without a contextual type gives nil,
// which nothing can call.
func noMisusedPromisesIsThenableReturningFunctionType(
  checker *shimchecker.Checker,
  location *shimast.Node,
  valueType *shimchecker.Type,
) bool {
  for _, part := range promiseUnionParts(constrainedPromiseType(checker, valueType)) {
    for _, signature := range checker.GetSignaturesOfType(part, shimchecker.SignatureKindCall) {
      if isThenableAtLocation(checker, location, constrainedPromiseType(checker, checker.GetReturnTypeOfSignature(signature))) {
        return true
      }
    }
  }
  return false
}

// noMisusedPromisesIsVoidReturningFunctionType reports whether a call of
// valueType can return void and never a thenable. Nothing can call nil.
func noMisusedPromisesIsVoidReturningFunctionType(
  checker *shimchecker.Checker,
  location *shimast.Node,
  valueType *shimchecker.Type,
) bool {
  hadVoid := false
  for _, part := range promiseUnionParts(constrainedPromiseType(checker, valueType)) {
    for _, signature := range checker.GetSignaturesOfType(part, shimchecker.SignatureKindCall) {
      returnType := constrainedPromiseType(checker, checker.GetReturnTypeOfSignature(signature))
      if isThenableAtLocation(checker, location, returnType) {
        return false
      }
      if returnType.Flags()&shimchecker.TypeFlagsVoid != 0 {
        hadVoid = true
      }
    }
  }
  return hadVoid
}
