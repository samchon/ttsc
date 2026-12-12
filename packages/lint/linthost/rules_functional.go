package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type functionalParameters struct{ optionsRule }
type functionalImmutableData struct{ optionsRule }
type functionalNoClassInheritance struct{ optionsRule }
type functionalNoClasses struct{ optionsRule }
type functionalNoConditionalStatements struct{ optionsRule }
type functionalNoExpressionStatements struct{ optionsRule }
type functionalNoLet struct{ optionsRule }
type functionalNoLoopStatements struct{ optionsRule }
type functionalNoMixedTypes struct{ optionsRule }
type functionalNoPromiseReject struct{ optionsRule }
type functionalNoReturnVoid struct{ optionsRule }
type functionalNoThisExpressions struct{ optionsRule }
type functionalNoThrowStatements struct{ optionsRule }
type functionalNoTryStatements struct{ optionsRule }
type functionalPreferImmutableTypes struct{ optionsRule }
type functionalPreferPropertySignatures struct{ optionsRule }
type functionalPreferReadonlyType struct{ optionsRule }
type functionalPreferTacit struct{ optionsRule }
type functionalReadonlyType struct{ optionsRule }
type functionalTypeDeclarationImmutability struct{ optionsRule }

func (functionalParameters) Name() string              { return "functional/functional-parameters" }
func (functionalImmutableData) Name() string           { return "functional/immutable-data" }
func (functionalNoClassInheritance) Name() string      { return "functional/no-class-inheritance" }
func (functionalNoClasses) Name() string               { return "functional/no-classes" }
func (functionalNoConditionalStatements) Name() string { return "functional/no-conditional-statements" }
func (functionalNoExpressionStatements) Name() string  { return "functional/no-expression-statements" }
func (functionalNoLet) Name() string                   { return "functional/no-let" }
func (functionalNoLoopStatements) Name() string        { return "functional/no-loop-statements" }
func (functionalNoMixedTypes) Name() string            { return "functional/no-mixed-types" }
func (functionalNoPromiseReject) Name() string         { return "functional/no-promise-reject" }
func (functionalNoReturnVoid) Name() string            { return "functional/no-return-void" }
func (functionalNoThisExpressions) Name() string       { return "functional/no-this-expressions" }
func (functionalNoThrowStatements) Name() string       { return "functional/no-throw-statements" }
func (functionalNoTryStatements) Name() string         { return "functional/no-try-statements" }
func (functionalPreferImmutableTypes) Name() string    { return "functional/prefer-immutable-types" }
func (functionalPreferPropertySignatures) Name() string {
  return "functional/prefer-property-signatures"
}
func (functionalPreferReadonlyType) Name() string { return "functional/prefer-readonly-type" }
func (functionalPreferTacit) Name() string        { return "functional/prefer-tacit" }
func (functionalReadonlyType) Name() string       { return "functional/readonly-type" }
func (functionalTypeDeclarationImmutability) Name() string {
  return "functional/type-declaration-immutability"
}

func (functionalParameters) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindParameter,
    shimast.KindIdentifier,
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindMethodDeclaration,
  }
}
func (functionalImmutableData) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindBinaryExpression,
    shimast.KindPrefixUnaryExpression,
    shimast.KindPostfixUnaryExpression,
    shimast.KindDeleteExpression,
    shimast.KindCallExpression,
  }
}
func (functionalNoClassInheritance) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindClassDeclaration, shimast.KindClassExpression}
}
func (functionalNoClasses) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindClassDeclaration, shimast.KindClassExpression}
}
func (functionalNoConditionalStatements) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindIfStatement, shimast.KindSwitchStatement}
}
func (functionalNoExpressionStatements) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindExpressionStatement}
}
func (functionalNoLet) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVariableDeclarationList}
}
func (functionalNoLoopStatements) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindForStatement,
    shimast.KindForInStatement,
    shimast.KindForOfStatement,
    shimast.KindWhileStatement,
    shimast.KindDoStatement,
  }
}
func (functionalNoMixedTypes) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindInterfaceDeclaration, shimast.KindTypeLiteral}
}
func (functionalNoPromiseReject) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (functionalNoReturnVoid) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindReturnStatement, shimast.KindFunctionDeclaration, shimast.KindFunctionExpression, shimast.KindArrowFunction, shimast.KindMethodDeclaration}
}
func (functionalNoThisExpressions) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindThisKeyword}
}
func (functionalNoThrowStatements) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindThrowStatement}
}
func (functionalNoTryStatements) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindTryStatement}
}
func (functionalPreferImmutableTypes) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVariableDeclaration, shimast.KindParameter, shimast.KindPropertyDeclaration, shimast.KindPropertySignature}
}
func (functionalPreferPropertySignatures) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindMethodSignature}
}
func (functionalPreferReadonlyType) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindArrayType, shimast.KindTupleType, shimast.KindTypeReference, shimast.KindPropertySignature}
}
func (functionalPreferTacit) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindArrowFunction}
}
func (functionalReadonlyType) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindTypeReference, shimast.KindTypeOperator}
}
func (functionalTypeDeclarationImmutability) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindInterfaceDeclaration, shimast.KindTypeAliasDeclaration}
}

type functionalNoLetOptions struct {
  functionalPatternOptions
  AllowInForLoopInit bool `json:"allowInForLoopInit"`
  AllowInFunctions   bool `json:"allowInFunctions"`
}

type functionalNoTryOptions struct {
  AllowCatch   bool `json:"allowCatch"`
  AllowFinally bool `json:"allowFinally"`
}

// functionalNoMixedTypesOptions gates the two container kinds the rule visits.
// Both default to true (an absent key leaves the container checked), so the
// pointers distinguish "not configured" from an explicit false.
type functionalNoMixedTypesOptions struct {
  CheckInterfaces   *bool `json:"checkInterfaces"`
  CheckTypeLiterals *bool `json:"checkTypeLiterals"`
}

// functionalNoReturnVoidOptions narrows what counts as a rejected return.
//
// `allowNull` and `allowUndefined` default to true, matching the rule's
// existing behavior: only a declared `void` return type is rejected. Setting
// either to false extends the rejection to that declared return type.
// `ignoreInferredTypes` defaults to false and, when true, spares a bare
// `return;` whose enclosing function declares no return type, which is the one
// place the rule reports a void-ness it inferred rather than read.
type functionalNoReturnVoidOptions struct {
  AllowNull           *bool `json:"allowNull"`
  AllowUndefined      *bool `json:"allowUndefined"`
  IgnoreInferredTypes bool  `json:"ignoreInferredTypes"`
}

// functionalPreferTacitOptions gates the member-expression callee shape.
// Defaults to true, keeping `x => service.handler(x)` reported as before.
type functionalPreferTacitOptions struct {
  CheckMemberExpressions *bool `json:"checkMemberExpressions"`
}

type functionalImmutableDataOptions struct {
  functionalPatternOptions
  IgnoreMapsAndSets bool `json:"ignoreMapsAndSets"`
}

type functionalParametersOptions struct {
  functionalPatternOptions
  AllowRestParameter    bool        `json:"allowRestParameter"`
  AllowArgumentsKeyword bool        `json:"allowArgumentsKeyword"`
  EnforceParameterCount interface{} `json:"enforceParameterCount"`
}

type functionalPreferImmutableTypesOptions struct {
  functionalPatternOptions
}

// functionalPreferReadonlyTypeOptions narrows which positions the rule polices.
// Both gates default to off, so an absent key leaves every visited position
// checked exactly as before.
type functionalPreferReadonlyTypeOptions struct {
  functionalPatternOptions
  AllowMutableReturnType bool        `json:"allowMutableReturnType"`
  IgnoreClass            interface{} `json:"ignoreClass"`
  IgnoreCollections      bool        `json:"ignoreCollections"`
  IgnoreInterface        bool        `json:"ignoreInterface"`
}

type functionalReadonlyTypeOptions struct {
  Prefer string `json:"prefer"`
}

type functionalPatternOptions struct {
  IgnoreIdentifierPattern interface{} `json:"ignoreIdentifierPattern"`
  IgnoreCodePattern       interface{} `json:"ignoreCodePattern"`
}

type functionalImmutabilityDeclarationOptions struct {
  functionalPatternOptions
  Rules            []functionalImmutabilityRule `json:"rules"`
  IgnoreInterfaces bool                         `json:"ignoreInterfaces"`
}

type functionalImmutabilityRule struct {
  Identifiers interface{} `json:"identifiers"`
}

var (
  functionalParametersOptionsCache              = newJSONOptionsCache[functionalParametersOptions](nil)
  functionalImmutableDataOptionsCache           = newJSONOptionsCache[functionalImmutableDataOptions](nil)
  functionalNoLetOptionsCache                   = newJSONOptionsCache[functionalNoLetOptions](nil)
  functionalNoMixedTypesOptionsCache            = newJSONOptionsCache[functionalNoMixedTypesOptions](nil)
  functionalNoReturnVoidOptionsCache            = newJSONOptionsCache[functionalNoReturnVoidOptions](nil)
  functionalNoTryOptionsCache                   = newJSONOptionsCache[functionalNoTryOptions](nil)
  functionalPreferImmutableTypesOptionsCache    = newJSONOptionsCache[functionalPreferImmutableTypesOptions](nil)
  functionalPreferReadonlyTypeOptionsCache      = newJSONOptionsCache[functionalPreferReadonlyTypeOptions](nil)
  functionalPreferTacitOptionsCache             = newJSONOptionsCache[functionalPreferTacitOptions](nil)
  functionalReadonlyTypeOptionsCache            = newJSONOptionsCache[functionalReadonlyTypeOptions](nil)
  functionalImmutabilityDeclarationOptionsCache = newJSONOptionsCache[functionalImmutabilityDeclarationOptions](nil)
)

func (functionalParameters) Check(ctx *Context, node *shimast.Node) {
  opts, _ := functionalParametersOptionsCache.getForContext(ctx)
  switch node.Kind {
  case shimast.KindParameter:
    param := node.AsParameterDeclaration()
    if param != nil && param.DotDotDotToken != nil && !opts.AllowRestParameter {
      if functionalShouldIgnore(ctx, opts.functionalPatternOptions, node, identifierText(param.Name())) {
        return
      }
      ctx.Report(node, "Unexpected rest parameter. Use a regular parameter of array type instead.")
    }
  case shimast.KindIdentifier:
    if opts.AllowArgumentsKeyword || identifierText(node) != "arguments" || isDeclarationName(node) {
      return
    }
    if functionalShouldIgnore(ctx, opts.functionalPatternOptions, node, "arguments") {
      return
    }
    ctx.Report(node, "Unexpected use of `arguments`. Use regular function arguments instead.")
  default:
    if opts.EnforceParameterCount == nil || opts.EnforceParameterCount == false {
      return
    }
    count := len(node.Parameters())
    exactlyOne := opts.EnforceParameterCount == "exactlyOne"
    if count > 0 && (!exactlyOne || count == 1) {
      return
    }
    if functionalShouldIgnore(ctx, opts.functionalPatternOptions, node, functionalFunctionLikeName(node)) {
      return
    }
    if exactlyOne {
      ctx.Report(node, "Functions must have exactly one parameter.")
    } else {
      ctx.Report(node, "Functions must have at least one parameter.")
    }
  }
}

func (functionalImmutableData) Check(ctx *Context, node *shimast.Node) {
  opts, _ := functionalImmutableDataOptionsCache.getForContext(ctx)
  switch node.Kind {
  case shimast.KindBinaryExpression:
    expr := node.AsBinaryExpression()
    if expr == nil || expr.OperatorToken == nil || !isAssignmentOperator(expr.OperatorToken.Kind) {
      return
    }
    if isMemberMutationTarget(expr.Left) {
      if functionalShouldIgnore(ctx, opts.functionalPatternOptions, expr.Left, functionalIdentifierTexts(expr.Left)...) {
        return
      }
      ctx.Report(expr.Left, "Modifying an existing object/array is not allowed.")
    }
  case shimast.KindPrefixUnaryExpression:
    expr := node.AsPrefixUnaryExpression()
    if expr != nil && isUpdateOperator(expr.Operator) && isMemberMutationTarget(expr.Operand) {
      if functionalShouldIgnore(ctx, opts.functionalPatternOptions, expr.Operand, functionalIdentifierTexts(expr.Operand)...) {
        return
      }
      ctx.Report(expr.Operand, "Modifying an existing object/array is not allowed.")
    }
  case shimast.KindPostfixUnaryExpression:
    expr := node.AsPostfixUnaryExpression()
    if expr != nil && isUpdateOperator(expr.Operator) && isMemberMutationTarget(expr.Operand) {
      if functionalShouldIgnore(ctx, opts.functionalPatternOptions, expr.Operand, functionalIdentifierTexts(expr.Operand)...) {
        return
      }
      ctx.Report(expr.Operand, "Modifying an existing object/array is not allowed.")
    }
  case shimast.KindDeleteExpression:
    expr := node.AsDeleteExpression()
    if expr != nil && isMemberMutationTarget(expr.Expression) {
      if functionalShouldIgnore(ctx, opts.functionalPatternOptions, expr.Expression, functionalIdentifierTexts(expr.Expression)...) {
        return
      }
      ctx.Report(expr.Expression, "Modifying an existing object/array is not allowed.")
    }
  case shimast.KindCallExpression:
    call := node.AsCallExpression()
    if call == nil || call.Expression == nil || call.Expression.Kind != shimast.KindPropertyAccessExpression {
      return
    }
    access := call.Expression.AsPropertyAccessExpression()
    if access == nil {
      return
    }
    method := identifierText(access.Name())
    if isMutableArrayMethod(method) || (!opts.IgnoreMapsAndSets && isMutableCollectionMethod(method)) {
      if functionalShouldIgnore(ctx, opts.functionalPatternOptions, call.Expression, functionalIdentifierTexts(call.Expression)...) {
        return
      }
      ctx.Report(call.Expression, "Modifying an existing object/array is not allowed.")
    }
  }
}

func (functionalNoClassInheritance) Check(ctx *Context, node *shimast.Node) {
  if hasModifier(node, shimast.KindAbstractKeyword) {
    ctx.Report(node, "Unexpected abstract class.")
    return
  }
  if classHasHeritage(node) {
    ctx.Report(node, "Unexpected inheritance, use composition instead.")
  }
}

func (functionalNoClasses) Check(ctx *Context, node *shimast.Node) {
  ctx.Report(node, "Unexpected class, use functions not classes.")
}

func (functionalNoConditionalStatements) Check(ctx *Context, node *shimast.Node) {
  switch node.Kind {
  case shimast.KindIfStatement:
    ctx.Report(node, "Unexpected if, use a conditional expression instead.")
  case shimast.KindSwitchStatement:
    ctx.Report(node, "Unexpected switch, use a conditional expression instead.")
  }
}

func (functionalNoExpressionStatements) Check(ctx *Context, node *shimast.Node) {
  text := strings.TrimSpace(nodeText(ctx.File, node))
  if strings.HasPrefix(text, `"use `) || strings.HasPrefix(text, `'use `) {
    return
  }
  ctx.Report(node, "Using expressions to cause side effects is not allowed.")
}

func (functionalNoLet) Check(ctx *Context, node *shimast.Node) {
  if !shimast.IsLet(node) {
    return
  }
  opts, _ := functionalNoLetOptionsCache.getForContext(ctx)
  if opts.AllowInForLoopInit && node.Parent != nil && node.Parent.Kind == shimast.KindForStatement {
    return
  }
  if opts.AllowInFunctions && hasAncestor(node, isFunctionLikeKind) {
    return
  }
  if functionalShouldIgnore(ctx, opts.functionalPatternOptions, node, functionalVariableDeclarationListNames(node)...) {
    return
  }
  start := keywordStart(ctx.File, node, "let")
  if start >= 0 {
    ctx.ReportRange(start, start+len("let"), "Unexpected let, use const instead.")
    return
  }
  ctx.Report(node, "Unexpected let, use const instead.")
}

func (functionalNoLoopStatements) Check(ctx *Context, node *shimast.Node) {
  ctx.Report(node, "Unexpected loop, use map or reduce instead.")
}

func (functionalNoMixedTypes) Check(ctx *Context, node *shimast.Node) {
  opts, _ := functionalNoMixedTypesOptionsCache.getForContext(ctx)
  switch node.Kind {
  case shimast.KindInterfaceDeclaration:
    if opts.CheckInterfaces != nil && !*opts.CheckInterfaces {
      return
    }
  case shimast.KindTypeLiteral:
    if opts.CheckTypeLiterals != nil && !*opts.CheckTypeLiterals {
      return
    }
  }
  members := containerMembers(node)
  if len(members) < 2 {
    return
  }
  first := ""
  for _, member := range members {
    kind := functionalMemberKind(member)
    if kind == "" {
      continue
    }
    if first == "" {
      first = kind
      continue
    }
    if first != kind {
      ctx.Report(member, "Only the same kind of members are allowed in types.")
      return
    }
  }
}

func (functionalNoPromiseReject) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call != nil && isMatchingPropertyAccess(call.Expression, "Promise", "reject") {
    ctx.Report(node, "Unexpected rejection, resolve an error instead.")
  }
}

func (functionalNoReturnVoid) Check(ctx *Context, node *shimast.Node) {
  opts, _ := functionalNoReturnVoidOptionsCache.getForContext(ctx)
  if node.Kind == shimast.KindReturnStatement {
    ret := node.AsReturnStatement()
    if ret == nil || ret.Expression != nil {
      return
    }
    if opts.IgnoreInferredTypes && functionalEnclosingReturnTypeText(ctx, node) == "" {
      return
    }
    ctx.Report(node, "Function must return a value.")
    return
  }
  switch functionalReturnTypeText(ctx, node) {
  case "void":
    ctx.Report(node, "Function must return a value.")
  case "null":
    if opts.AllowNull != nil && !*opts.AllowNull {
      ctx.Report(node, "Function must return a value.")
    }
  case "undefined":
    if opts.AllowUndefined != nil && !*opts.AllowUndefined {
      ctx.Report(node, "Function must return a value.")
    }
  }
}

// functionalEnclosingReturnTypeText returns the declared return type text of the
// nearest function-like ancestor of `node`, or "" when that function declares
// none. A bare `return;` there is the only place the rule reports a void-ness it
// inferred instead of reading, which is what `ignoreInferredTypes` spares.
//
// The walk stops at the nearest function-like of ANY kind. Skipping a
// constructor or a set accessor, neither of which may annotate a return type,
// would attribute an enclosing function's annotation to a `return;` that has
// nothing to do with it. A get accessor may annotate one, and
// functionalReturnTypeText reads it.
func functionalEnclosingReturnTypeText(ctx *Context, node *shimast.Node) string {
  for parent := node.Parent; parent != nil; parent = parent.Parent {
    if !isFunctionLikeKind(parent) {
      continue
    }
    return functionalReturnTypeText(ctx, parent)
  }
  return ""
}

func (functionalNoThisExpressions) Check(ctx *Context, node *shimast.Node) {
  ctx.Report(node, "Unexpected this, use functions not classes.")
}

func (functionalNoThrowStatements) Check(ctx *Context, node *shimast.Node) {
  ctx.Report(node, "Unexpected throw, throwing exceptions is not functional.")
}

func (functionalNoTryStatements) Check(ctx *Context, node *shimast.Node) {
  opts, _ := functionalNoTryOptionsCache.getForContext(ctx)
  try := node.AsTryStatement()
  if try == nil {
    return
  }
  if try.CatchClause != nil && !opts.AllowCatch {
    ctx.Report(node, "Unexpected try-catch, this pattern is not functional.")
    return
  }
  if try.FinallyBlock != nil && !opts.AllowFinally {
    ctx.Report(node, "Unexpected try-finally, this pattern is not functional.")
  }
}

func (functionalPreferImmutableTypes) Check(ctx *Context, node *shimast.Node) {
  opts, _ := functionalPreferImmutableTypesOptionsCache.getForContext(ctx)
  typeNode := declarationTypeNode(node)
  if typeNode == nil || !functionalMutableType(typeNode) {
    return
  }
  if functionalShouldIgnore(ctx, opts.functionalPatternOptions, node, functionalDeclarationName(node)) ||
    functionalShouldIgnore(ctx, opts.functionalPatternOptions, typeNode) {
    return
  }
  ctx.Report(typeNode, "Type should be readonly or immutable.")
}

func (functionalPreferPropertySignatures) Check(ctx *Context, node *shimast.Node) {
  ctx.Report(node, "Use a property signature instead of a method signature.")
}

func (functionalPreferReadonlyType) Check(ctx *Context, node *shimast.Node) {
  opts, _ := functionalPreferReadonlyTypeOptionsCache.getForContext(ctx)
  if opts.IgnoreInterface && hasAncestor(node, func(ancestor *shimast.Node) bool {
    return ancestor.Kind == shimast.KindInterfaceDeclaration
  }) {
    return
  }
  if functionalIgnoreClassSkips(opts.IgnoreClass, node) {
    return
  }
  if opts.AllowMutableReturnType && isFunctionLikeReturnTypePosition(node) {
    return
  }
  if opts.IgnoreCollections && isFunctionalCollectionTypeNode(node) {
    return
  }
  switch node.Kind {
  case shimast.KindArrayType:
    if !isReadonlyTypeNode(node) {
      if functionalShouldIgnore(ctx, opts.functionalPatternOptions, node) {
        return
      }
      ctx.Report(node, "Only readonly arrays allowed.")
    }
  case shimast.KindTupleType:
    if !isReadonlyTypeNode(node) {
      if functionalShouldIgnore(ctx, opts.functionalPatternOptions, node) {
        return
      }
      ctx.Report(node, "Only readonly tuples allowed.")
    }
  case shimast.KindTypeReference:
    if isMutableTypeReference(node) {
      if functionalShouldIgnore(ctx, opts.functionalPatternOptions, node, functionalIdentifierTexts(node)...) {
        return
      }
      ctx.Report(node, "Only readonly types allowed.")
    }
  case shimast.KindPropertySignature:
    if !hasModifier(node, shimast.KindReadonlyKeyword) {
      if functionalShouldIgnore(ctx, opts.functionalPatternOptions, node, functionalDeclarationName(node)) {
        return
      }
      ctx.Report(node, "A readonly modifier is required.")
    }
  }
}

func (functionalPreferTacit) Check(ctx *Context, node *shimast.Node) {
  opts, _ := functionalPreferTacitOptionsCache.getForContext(ctx)
  text := compactFunctionalWhitespace(nodeText(ctx.File, node))
  if !isTacitWrapperText(text) {
    return
  }
  if opts.CheckMemberExpressions != nil && !*opts.CheckMemberExpressions &&
    isTacitWrapperMemberCallee(text) {
    return
  }
  ctx.Report(node, "Potentially unnecessary function wrapper.")
}

// isTacitWrapperMemberCallee reports whether the wrapper's callee is a member
// expression (`service.handler`) rather than a bare identifier. `text` has
// already satisfied isTacitWrapperText, so the split and the `(` are present.
func isTacitWrapperMemberCallee(text string) bool {
  parts := strings.Split(text, "=>")
  if len(parts) != 2 {
    return false
  }
  call := parts[1]
  open := strings.LastIndex(call, "(")
  if open <= 0 {
    return false
  }
  return strings.Contains(call[:open], ".")
}

func (functionalReadonlyType) Check(ctx *Context, node *shimast.Node) {
  opts, _ := functionalReadonlyTypeOptionsCache.getForContext(ctx)
  prefer := opts.Prefer
  if prefer == "" {
    prefer = "keyword"
  }
  switch node.Kind {
  case shimast.KindTypeReference:
    if prefer == "keyword" && identifierText(node.AsTypeReferenceNode().TypeName) == "ReadonlyArray" {
      ctx.Report(node, "Use the readonly keyword instead of ReadonlyArray<T>.")
    }
  case shimast.KindTypeOperator:
    if prefer == "generic" && strings.HasPrefix(strings.TrimSpace(nodeText(ctx.File, node)), "readonly ") {
      ctx.Report(node, "Use Readonly<T> instead of the readonly keyword.")
    }
  }
}

func (functionalTypeDeclarationImmutability) Check(ctx *Context, node *shimast.Node) {
  opts, _ := functionalImmutabilityDeclarationOptionsCache.getForContext(ctx)
  if opts.IgnoreInterfaces && node.Kind == shimast.KindInterfaceDeclaration {
    return
  }
  name := functionalTypeDeclarationName(node)
  if functionalShouldIgnore(ctx, opts.functionalPatternOptions, node, name) {
    return
  }
  if !functionalDeclarationRuleApplies(ctx, opts, name) {
    return
  }
  if functionalDeclarationIsMutable(node) {
    ctx.Report(node, "Type declaration should only expose readonly members and immutable property types.")
  }
}

func isMemberMutationTarget(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  node = stripParens(node)
  return node != nil && (node.Kind == shimast.KindPropertyAccessExpression || node.Kind == shimast.KindElementAccessExpression)
}

func functionalShouldIgnore(ctx *Context, opts functionalPatternOptions, node *shimast.Node, identifiers ...string) bool {
  if functionalPatternOptionMatches(ctx, opts.IgnoreCodePattern, strings.TrimSpace(nodeText(ctx.File, node))) {
    return true
  }
  for _, name := range identifiers {
    if functionalPatternOptionMatches(ctx, opts.IgnoreIdentifierPattern, name) {
      return true
    }
  }
  return false
}

func isUpdateOperator(kind shimast.Kind) bool {
  return kind == shimast.KindPlusPlusToken || kind == shimast.KindMinusMinusToken
}

func isMutableArrayMethod(name string) bool {
  switch name {
  case "copyWithin", "fill", "pop", "push", "reverse", "shift", "sort", "splice", "unshift":
    return true
  default:
    return false
  }
}

func isMutableCollectionMethod(name string) bool {
  switch name {
  case "add", "clear", "delete", "set":
    return true
  default:
    return false
  }
}

func classHasHeritage(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindClassDeclaration:
    decl := node.AsClassDeclaration()
    return decl != nil && decl.HeritageClauses != nil && len(decl.HeritageClauses.Nodes) > 0
  case shimast.KindClassExpression:
    decl := node.AsClassExpression()
    return decl != nil && decl.HeritageClauses != nil && len(decl.HeritageClauses.Nodes) > 0
  default:
    return false
  }
}

func hasAncestor(node *shimast.Node, pred func(*shimast.Node) bool) bool {
  for cur := node.Parent; cur != nil; cur = cur.Parent {
    if pred(cur) {
      return true
    }
  }
  return false
}

func functionalMemberKind(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  switch node.Kind {
  case shimast.KindPropertySignature, shimast.KindPropertyDeclaration:
    return "property"
  case shimast.KindMethodSignature, shimast.KindMethodDeclaration:
    return "method"
  case shimast.KindCallSignature:
    return "call"
  case shimast.KindIndexSignature:
    return "index"
  default:
    return ""
  }
}

func isDeclarationName(node *shimast.Node) bool {
  if node == nil || node.Parent == nil {
    return false
  }
  parent := node.Parent
  switch parent.Kind {
  case shimast.KindVariableDeclaration:
    decl := parent.AsVariableDeclaration()
    return decl != nil && decl.Name() == node
  case shimast.KindParameter:
    decl := parent.AsParameterDeclaration()
    return decl != nil && decl.Name() == node
  case shimast.KindFunctionDeclaration, shimast.KindClassDeclaration, shimast.KindInterfaceDeclaration, shimast.KindTypeAliasDeclaration:
    return true
  default:
    return false
  }
}

// functionalReturnTypeText returns the declared return-type text of a
// signature-bearing node, or "" when it declares none. It reads the same
// signature table isFunctionLikeReturnTypePosition uses, so a get accessor is
// not mistaken for a declaration that cannot annotate its return type.
func functionalReturnTypeText(ctx *Context, node *shimast.Node) string {
  return strings.TrimSpace(nodeText(ctx.File, signatureReturnTypeNode(node)))
}

func functionalFunctionLikeName(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  switch node.Kind {
  case shimast.KindFunctionDeclaration:
    if decl := node.AsFunctionDeclaration(); decl != nil {
      return identifierText(decl.Name())
    }
  case shimast.KindMethodDeclaration:
    if decl := node.AsMethodDeclaration(); decl != nil {
      return identifierText(decl.Name())
    }
  }
  return ""
}

func declarationTypeNode(node *shimast.Node) *shimast.Node {
  if node == nil {
    return nil
  }
  switch node.Kind {
  case shimast.KindVariableDeclaration:
    if decl := node.AsVariableDeclaration(); decl != nil {
      return decl.Type
    }
  case shimast.KindParameter:
    if decl := node.AsParameterDeclaration(); decl != nil {
      return decl.Type
    }
  case shimast.KindPropertyDeclaration:
    if decl := node.AsPropertyDeclaration(); decl != nil {
      return decl.Type
    }
  case shimast.KindPropertySignature:
    if decl := node.AsPropertySignatureDeclaration(); decl != nil {
      return decl.Type
    }
  }
  return nil
}

func functionalDeclarationName(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  switch node.Kind {
  case shimast.KindVariableDeclaration:
    if decl := node.AsVariableDeclaration(); decl != nil {
      return identifierText(decl.Name())
    }
  case shimast.KindParameter:
    if decl := node.AsParameterDeclaration(); decl != nil {
      return identifierText(decl.Name())
    }
  case shimast.KindPropertyDeclaration:
    if decl := node.AsPropertyDeclaration(); decl != nil {
      return identifierText(decl.Name())
    }
  case shimast.KindPropertySignature:
    if decl := node.AsPropertySignatureDeclaration(); decl != nil {
      return identifierText(decl.Name())
    }
  case shimast.KindFunctionDeclaration:
    if decl := node.AsFunctionDeclaration(); decl != nil {
      return identifierText(decl.Name())
    }
  case shimast.KindMethodDeclaration:
    if decl := node.AsMethodDeclaration(); decl != nil {
      return identifierText(decl.Name())
    }
  }
  return ""
}

func functionalVariableDeclarationListNames(node *shimast.Node) []string {
  list := node.AsVariableDeclarationList()
  if list == nil || list.Declarations == nil {
    return nil
  }
  names := make([]string, 0, len(list.Declarations.Nodes))
  for _, child := range list.Declarations.Nodes {
    if name := functionalDeclarationName(child); name != "" {
      names = append(names, name)
    }
  }
  return names
}

func functionalIdentifierTexts(node *shimast.Node) []string {
  var names []string
  walkDescendants(node, func(child *shimast.Node) {
    if name := identifierText(child); name != "" {
      names = append(names, name)
    }
  })
  return names
}

func functionalMutableType(node *shimast.Node) bool {
  if node == nil || isReadonlyTypeNode(node) {
    return false
  }
  switch node.Kind {
  case shimast.KindArrayType, shimast.KindTupleType:
    return true
  case shimast.KindTypeReference:
    return isMutableTypeReference(node)
  case shimast.KindTypeLiteral:
    return functionalTypeLiteralIsMutable(node)
  default:
    found := false
    walkDescendants(node, func(child *shimast.Node) {
      if child != node && functionalMutableType(child) {
        found = true
      }
    })
    return found
  }
}

func isReadonlyTypeNode(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  return node.Kind == shimast.KindTypeOperator ||
    (node.Parent != nil && node.Parent.Kind == shimast.KindTypeOperator &&
      strings.HasPrefix(strings.TrimSpace(nodeText(nilSafeFile(node), node.Parent)), "readonly "))
}

func nilSafeFile(node *shimast.Node) *shimast.SourceFile {
  for cur := node; cur != nil; cur = cur.Parent {
    if cur.Kind == shimast.KindSourceFile {
      return cur.AsSourceFile()
    }
  }
  return nil
}

// isFunctionLikeReturnTypePosition reports whether `node` is the return-type
// annotation of any signature-bearing declaration, or sits inside one. The rule
// visits type nodes, so a mutable array nested in the return type is the same
// position as the return type itself.
//
// Every kind that can carry a return-type annotation is listed: leaving call
// signatures, construct signatures, constructor types, or a get accessor out
// would let the same option answer differently for the same position depending
// on how the signature was spelled.
func isFunctionLikeReturnTypePosition(node *shimast.Node) bool {
  for current := node; current != nil && current.Parent != nil; current = current.Parent {
    typeNode := signatureReturnTypeNode(current.Parent)
    if typeNode != nil && typeNode == current {
      return true
    }
  }
  return false
}

// signatureReturnTypeNode returns the declared return-type node of `node`, or
// nil when `node` carries no signature or declares no return type.
//
// Do not replace this table with typescript-go's own FunctionLikeData().Type:
// an index signature embeds the same base, so that accessor also returns the
// value type of `{ [k: string]: string[] }`, which is not a return type. The
// three kinds this table omits, a constructor, a set accessor, and an index
// signature, are exactly the ones whose Type field means something else.
func signatureReturnTypeNode(node *shimast.Node) *shimast.Node {
  switch node.Kind {
  case shimast.KindFunctionDeclaration:
    if decl := node.AsFunctionDeclaration(); decl != nil {
      return decl.Type
    }
  case shimast.KindFunctionExpression:
    if decl := node.AsFunctionExpression(); decl != nil {
      return decl.Type
    }
  case shimast.KindArrowFunction:
    if decl := node.AsArrowFunction(); decl != nil {
      return decl.Type
    }
  case shimast.KindMethodDeclaration:
    if decl := node.AsMethodDeclaration(); decl != nil {
      return decl.Type
    }
  case shimast.KindMethodSignature:
    if decl := node.AsMethodSignatureDeclaration(); decl != nil {
      return decl.Type
    }
  case shimast.KindGetAccessor:
    if decl := node.AsGetAccessorDeclaration(); decl != nil {
      return decl.Type
    }
  case shimast.KindFunctionType:
    if decl := node.AsFunctionTypeNode(); decl != nil {
      return decl.Type
    }
  case shimast.KindConstructorType:
    if decl := node.AsConstructorTypeNode(); decl != nil {
      return decl.Type
    }
  case shimast.KindCallSignature:
    if decl := node.AsCallSignatureDeclaration(); decl != nil {
      return decl.Type
    }
  case shimast.KindConstructSignature:
    if decl := node.AsConstructSignatureDeclaration(); decl != nil {
      return decl.Type
    }
  }
  return nil
}

// isFunctionalClassMemberPosition reports whether `node` sits inside a class,
// and whether that position is a field. `ignoreClass: true` skips anything
// under a class, its heritage clause and type parameters included, the same
// ancestor test `ignoreInterface` applies. `"fieldsOnly"` narrows that to field
// declarations, leaving methods, accessors, and constructor parameters checked.
func isFunctionalClassMemberPosition(node *shimast.Node) (inClass bool, inField bool) {
  for parent := node.Parent; parent != nil; parent = parent.Parent {
    switch parent.Kind {
    case shimast.KindPropertyDeclaration:
      inField = true
    case shimast.KindClassDeclaration, shimast.KindClassExpression:
      return true, inField
    }
  }
  return false, false
}

// functionalIgnoreClassSkips resolves the `boolean | "fieldsOnly"` option
// against a visited node's class position.
func functionalIgnoreClassSkips(option interface{}, node *shimast.Node) bool {
  if option == nil || option == false {
    return false
  }
  inClass, inField := isFunctionalClassMemberPosition(node)
  if !inClass {
    return false
  }
  if option == "fieldsOnly" {
    return inField
  }
  return option == true
}

// isFunctionalCollectionTypeNode reports whether `node` is an array, tuple, or
// mutable built-in collection reference, the set `ignoreCollections` spares.
func isFunctionalCollectionTypeNode(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindArrayType, shimast.KindTupleType:
    return true
  case shimast.KindTypeReference:
    return isMutableTypeReference(node)
  default:
    return false
  }
}

func isMutableTypeReference(node *shimast.Node) bool {
  ref := node.AsTypeReferenceNode()
  if ref == nil || ref.TypeName == nil {
    return false
  }
  switch identifierText(ref.TypeName) {
  case "Array", "Map", "Set", "WeakMap", "WeakSet":
    return true
  default:
    return false
  }
}

func functionalTypeLiteralIsMutable(node *shimast.Node) bool {
  lit := node.AsTypeLiteralNode()
  if lit == nil || lit.Members == nil {
    return false
  }
  for _, member := range lit.Members.Nodes {
    if member == nil {
      continue
    }
    if member.Kind == shimast.KindPropertySignature && !hasModifier(member, shimast.KindReadonlyKeyword) {
      return true
    }
    if functionalMutableType(declarationTypeNode(member)) {
      return true
    }
  }
  return false
}

func compactFunctionalWhitespace(text string) string {
  text = strings.TrimSpace(text)
  text = strings.Join(strings.Fields(text), "")
  return strings.TrimSuffix(text, ";")
}

func isTacitWrapperText(text string) bool {
  parts := strings.Split(text, "=>")
  if len(parts) != 2 {
    return false
  }
  param := tacitWrapperParameterName(strings.Trim(parts[0], "()"))
  if param == "" {
    return false
  }
  call := parts[1]
  if !strings.HasSuffix(call, ")") {
    return false
  }
  open := strings.LastIndex(call, "(")
  if open <= 0 {
    return false
  }
  callee := call[:open]
  arg := strings.TrimSuffix(call[open+1:], ")")
  return arg == param && isFunctionalMemberChain(callee)
}

// tacitWrapperParameterName returns the bare identifier of a single
// arrow-function parameter, peeling off a `: Type` annotation and an
// optional `?` so the rule still matches typed wrappers like
// `(value: number) => transform(value)`. Returns "" when the parameter
// list is empty, contains a destructured pattern, or has more than one
// parameter (a multi-arg list is split by `=>` further upstream).
func tacitWrapperParameterName(param string) string {
  if param == "" {
    return ""
  }
  // Strip default value: `x = 0`. The default would re-evaluate
  // inside the wrapper, so the tacit form would lose it — bail.
  if strings.ContainsRune(param, '=') {
    return ""
  }
  // Strip optional marker and type annotation.
  if i := strings.IndexRune(param, ':'); i >= 0 {
    param = param[:i]
  }
  param = strings.TrimSuffix(param, "?")
  param = strings.TrimSpace(param)
  if !isFunctionalIdentifier(param) {
    return ""
  }
  return param
}

func isFunctionalMemberChain(text string) bool {
  parts := strings.Split(text, ".")
  for _, part := range parts {
    if !isFunctionalIdentifier(part) {
      return false
    }
  }
  return true
}

func isFunctionalIdentifier(text string) bool {
  if text == "" {
    return false
  }
  for i, r := range text {
    if i == 0 {
      if r == '_' || r == '$' || ('A' <= r && r <= 'Z') || ('a' <= r && r <= 'z') {
        continue
      }
      return false
    }
    if r == '_' || r == '$' || ('A' <= r && r <= 'Z') || ('a' <= r && r <= 'z') || ('0' <= r && r <= '9') {
      continue
    }
    return false
  }
  return true
}

func functionalTypeDeclarationName(node *shimast.Node) string {
  switch node.Kind {
  case shimast.KindInterfaceDeclaration:
    if decl := node.AsInterfaceDeclaration(); decl != nil {
      return identifierText(decl.Name())
    }
  case shimast.KindTypeAliasDeclaration:
    if decl := node.AsTypeAliasDeclaration(); decl != nil {
      return identifierText(decl.Name())
    }
  }
  return ""
}

func functionalDeclarationRuleApplies(ctx *Context, opts functionalImmutabilityDeclarationOptions, name string) bool {
  if len(opts.Rules) == 0 {
    return true
  }
  for _, rule := range opts.Rules {
    if functionalPatternOptionMatches(ctx, rule.Identifiers, name) {
      return true
    }
  }
  return false
}

func functionalPatternOptionMatches(ctx *Context, raw interface{}, text string) bool {
  switch value := raw.(type) {
  case string:
    return functionalPatternMatches(ctx, value, text)
  case []interface{}:
    for _, item := range value {
      if pattern, ok := item.(string); ok && functionalPatternMatches(ctx, pattern, text) {
        return true
      }
    }
  }
  return false
}

func functionalPatternMatches(ctx *Context, pattern, name string) bool {
  if pattern == "" || name == "" {
    return false
  }
  if pattern == name {
    return true
  }
  re, err := ctx.compileUserPattern(pattern)
  return err == nil && re.MatchString(name)
}

func functionalDeclarationIsMutable(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindInterfaceDeclaration:
    for _, member := range containerMembers(node) {
      if member.Kind == shimast.KindPropertySignature && !hasModifier(member, shimast.KindReadonlyKeyword) {
        return true
      }
      if functionalMutableType(declarationTypeNode(member)) {
        return true
      }
    }
  case shimast.KindTypeAliasDeclaration:
    decl := node.AsTypeAliasDeclaration()
    return decl != nil && functionalMutableType(decl.Type)
  }
  return false
}

func init() {
  Register(functionalParameters{})
  Register(functionalImmutableData{})
  Register(functionalNoClassInheritance{})
  Register(functionalNoClasses{})
  Register(functionalNoConditionalStatements{})
  Register(functionalNoExpressionStatements{})
  Register(functionalNoLet{})
  Register(functionalNoLoopStatements{})
  Register(functionalNoMixedTypes{})
  Register(functionalNoPromiseReject{})
  Register(functionalNoReturnVoid{})
  Register(functionalNoThisExpressions{})
  Register(functionalNoThrowStatements{})
  Register(functionalNoTryStatements{})
  Register(functionalPreferImmutableTypes{})
  Register(functionalPreferPropertySignatures{})
  Register(functionalPreferReadonlyType{})
  Register(functionalPreferTacit{})
  Register(functionalReadonlyType{})
  Register(functionalTypeDeclarationImmutability{})
}
