// Extended @typescript-eslint rules that read the syntax and the scopes of one
// file; only no-array-delete asks the checker. Rules here complement the core set in
// rules_ts.go; the split is by recommendation tier — this file covers
// rules that appear in typescript-eslint strict, stylistic, or as
// commonly-requested extras. Each rule is registered in init() below.
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// noConfusingNonNullAssertion: `a! == b` and `a! in b` read ambiguously. So
// does every left side that ends with the assertion, as in `a + b! == c`.
type noConfusingNonNullAssertion struct{}

func (noConfusingNonNullAssertion) Name() string { return "typescript/no-confusing-non-null-assertion" }
func (noConfusingNonNullAssertion) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression}
}
func (noConfusingNonNullAssertion) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil || expr.Left == nil {
    return
  }
  switch expr.OperatorToken.Kind {
  case shimast.KindEqualsEqualsToken,
    shimast.KindEqualsEqualsEqualsToken,
    shimast.KindExclamationEqualsToken,
    shimast.KindExclamationEqualsEqualsToken,
    shimast.KindEqualsToken,
    shimast.KindInKeyword,
    shimast.KindInstanceOfKeyword:
  default:
    return
  }
  if strings.HasSuffix(ctx.File.Text()[:expr.Left.End()], "!") {
    ctx.Report(node, "Confusing combination of a non-null assertion and the operator after it.")
  }
}

// noDuplicateEnumValues: `enum E { A = 1, B = 1 }` — duplicate values
// silently collapse.
type noDuplicateEnumValues struct{}

func (noDuplicateEnumValues) Name() string { return "typescript/no-duplicate-enum-values" }
func (noDuplicateEnumValues) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindEnumDeclaration}
}
func (noDuplicateEnumValues) Check(ctx *Context, node *shimast.Node) {
  decl := node.AsEnumDeclaration()
  if decl == nil || decl.Members == nil {
    return
  }
  seen := map[string]bool{}
  for _, member := range decl.Members.Nodes {
    if member == nil {
      continue
    }
    em := member.AsEnumMember()
    if em == nil || em.Initializer == nil {
      continue
    }
    init := stripParens(em.Initializer)
    number := unsignedOperand(init, shimast.KindPlusToken, shimast.KindMinusToken)
    var key string
    switch number.Kind {
    case shimast.KindNumericLiteral, shimast.KindBigIntLiteral:
      key = "n:" + numericLiteralText(number)
      if number != init && init.AsPrefixUnaryExpression().Operator == shimast.KindMinusToken {
        key = "n:-" + numericLiteralText(number)
      }
    case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
      if number != init {
        continue
      }
      key = "s:" + stringLiteralText(init)
    default:
      continue
    }
    if seen[key] {
      ctx.Report(member, "Duplicate enum member value.")
      continue
    }
    seen[key] = true
  }
}

// noMixedEnums: forbid enums that mix numeric and string member shapes.
// A single enum with `{ A, B = "two" }` produces broken reverse mappings
// and surprising assignability. typescript-eslint recommended:
// https://typescript-eslint.io/rules/no-mixed-enums/
type noMixedEnums struct{}

func (noMixedEnums) Name() string { return "typescript/no-mixed-enums" }
func (noMixedEnums) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindEnumDeclaration}
}
func (noMixedEnums) Check(ctx *Context, node *shimast.Node) {
  decl := node.AsEnumDeclaration()
  if decl == nil || decl.Members == nil {
    return
  }
  // The first member whose value is known decides what the others must hold. A
  // member whose value the syntax does not tell is left out. The declarations of
  // one name in one scope are one enum, and each reports its own members.
  enum := identifierText(node.Name())
  known := map[string]enumValueKind{}
  expected := enumValueUnknown
  forEachFileNode(ctx, shimast.KindEnumDeclaration, func(part *shimast.Node) {
    if part.Parent != node.Parent || part.Pos() > node.Pos() || identifierText(part.Name()) != enum {
      return
    }
    for _, member := range part.AsEnumDeclaration().Members.Nodes {
      kind := enumValueNumber
      if init := member.AsEnumMember().Initializer; init != nil {
        kind = enumValueKindOf(init, enum, known)
      }
      if name := staticPropertyKey(ctx.File, member.Name()); name != "" {
        known[name] = kind
      }
      switch {
      case kind == enumValueUnknown:
      case expected == enumValueUnknown:
        expected = kind
      case kind != expected && part == node:
        ctx.Report(member, "Mixing string and number enum values is not allowed.")
      }
    }
  })
}

// enumValueKind is what the syntax tells about the value of an enum member.
type enumValueKind int

const (
  enumValueUnknown enumValueKind = iota
  enumValueNumber
  enumValueString
)

// enumValueKindOf returns the kind of an initializer in the enum named enum,
// whose earlier members are in known.
func enumValueKindOf(node *shimast.Node, enum string, known map[string]enumValueKind) enumValueKind {
  node = stripParens(node)
  switch node.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral, shimast.KindTemplateExpression:
    return enumValueString
  case shimast.KindNumericLiteral, shimast.KindPrefixUnaryExpression:
    return enumValueNumber
  case shimast.KindIdentifier:
    return known[identifierText(node)]
  case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
    if parts, ok := referenceMemberParts(node); ok && parts.staticKey != nil &&
      identifierText(parts.object) == enum {
      return known[*parts.staticKey]
    }
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    if binary.OperatorToken.Kind != shimast.KindPlusToken {
      return enumValueNumber
    }
    left, right := enumValueKindOf(binary.Left, enum, known), enumValueKindOf(binary.Right, enum, known)
    if left == enumValueString || right == enumValueString {
      return enumValueString
    }
    if left == enumValueNumber && right == enumValueNumber {
      return enumValueNumber
    }
  }
  return enumValueUnknown
}

// noExtraNonNullAssertion: `a!!` / `a!?.b` collapses two assertions.
type noExtraNonNullAssertion struct{}

func (noExtraNonNullAssertion) Name() string { return "typescript/no-extra-non-null-assertion" }
func (noExtraNonNullAssertion) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNonNullExpression}
}
func (noExtraNonNullAssertion) Check(ctx *Context, node *shimast.Node) {
  outer := node
  for outer.Parent.Kind == shimast.KindParenthesizedExpression {
    outer = outer.Parent
  }
  parent := outer.Parent
  message := "Forbidden extra non-null assertion."
  if continuesChain(outer) && hasQuestionDot(parent) {
    // `?.` already admits the values that the assertion denies.
    ctx.ReportFix(node, message, TextEdit{Pos: node.End() - 1, End: node.End()})
    return
  }
  if parent.Kind != shimast.KindNonNullExpression {
    return
  }
  // The outer NonNullExpression spans `a!!`; the redundant `!` is the
  // last byte before the outer's End. Deleting [parent.End()-1, parent.End())
  // collapses `a!!` to `a!` while preserving any source already after the
  // outer expression.
  pos := parent.End() - 1
  if pos < 0 || pos >= len(ctx.File.Text()) || ctx.File.Text()[pos] != '!' {
    ctx.Report(node, message)
    return
  }
  ctx.ReportFix(
    node,
    message,
    TextEdit{Pos: pos, End: pos + 1, Text: ""},
  )
}

// noNonNullAssertedOptionalChain: `foo?.bar!` — the chain produces
// undefined; asserting non-null on the whole chain defeats the chain. An
// assertion inside a chain, as in `foo?.bar!.baz`, says nothing about its end.
type noNonNullAssertedOptionalChain struct{}

func (noNonNullAssertedOptionalChain) Name() string {
  return "typescript/no-non-null-asserted-optional-chain"
}
func (noNonNullAssertedOptionalChain) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNonNullExpression}
}
func (noNonNullAssertedOptionalChain) Check(ctx *Context, node *shimast.Node) {
  inner := node.AsNonNullExpression()
  if inner == nil || inner.Expression == nil {
    return
  }
  chain := inner.Expression
  if chain.Kind == shimast.KindParenthesizedExpression {
    // The parentheses end the chain, so its value is what is asserted.
    chain = stripParens(chain)
  } else if continuesChain(node) {
    return
  }
  if containsOptionalChain(chain) {
    ctx.Report(node, "Optional chain expressions can return undefined; non-null assertion bypasses that check.")
  }
}

// continuesChain reports whether an access, a call or another assertion takes
// node as the next link of its chain.
func continuesChain(node *shimast.Node) bool {
  switch parent := node.Parent; parent.Kind {
  case shimast.KindPropertyAccessExpression,
    shimast.KindElementAccessExpression,
    shimast.KindCallExpression,
    shimast.KindNonNullExpression:
    return parent.Expression() == node
  }
  return false
}

// hasQuestionDot reports whether node is an access or a call written with `?.`.
func hasQuestionDot(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindPropertyAccessExpression:
    return node.AsPropertyAccessExpression().QuestionDotToken != nil
  case shimast.KindElementAccessExpression:
    return node.AsElementAccessExpression().QuestionDotToken != nil
  case shimast.KindCallExpression:
    return node.AsCallExpression().QuestionDotToken != nil
  }
  return false
}

// containsOptionalChain reports whether node or any of its left-hand
// sub-expressions uses the optional-chaining operator (?.). It descends
// through accesses, calls and non-null assertions and stops at any other
// node kind.
func containsOptionalChain(node *shimast.Node) bool {
  for node != nil {
    switch node.Kind {
    case shimast.KindPropertyAccessExpression,
      shimast.KindElementAccessExpression,
      shimast.KindCallExpression:
      if hasQuestionDot(node) {
        return true
      }
    case shimast.KindNonNullExpression:
    default:
      return false
    }
    node = node.Expression()
  }
  return false
}

// noMisusedNew: a `constructor` method on a type, a construct signature by
// which an interface returns itself, or a `new` method by which a class does —
// none of them declares the constructor its author expects.
type noMisusedNew struct{}

func (noMisusedNew) Name() string { return "typescript/no-misused-new" }
func (noMisusedNew) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindInterfaceDeclaration,
    shimast.KindTypeLiteral,
    shimast.KindClassDeclaration,
    shimast.KindClassExpression,
  }
}
func (noMisusedNew) Check(ctx *Context, node *shimast.Node) {
  owner := ""
  if node.Kind != shimast.KindTypeLiteral {
    owner = identifierText(node.Name())
  }
  returnsOwner := func(member *shimast.Node) bool {
    result := member.Type()
    return owner != "" && result != nil && result.Kind == shimast.KindTypeReference &&
      identifierText(result.AsTypeReferenceNode().TypeName) == owner
  }
  for _, member := range containerMembers(node) {
    switch member.Kind {
    case shimast.KindMethodSignature:
      if staticPropertyKey(ctx.File, member.Name()) == "constructor" {
        ctx.Report(member, "Interfaces cannot have constructors. Use a class instead.")
      }
    case shimast.KindConstructSignature:
      if returnsOwner(member) {
        ctx.Report(member, "Interfaces cannot be constructed, only classes.")
      }
    case shimast.KindMethodDeclaration:
      if identifierText(member.Name()) == "new" && member.Body() == nil && returnsOwner(member) {
        ctx.Report(member, "Classes cannot have a method named `new`. Declare a `constructor`.")
      }
    }
  }
}

// noUnnecessaryParameterPropertyAssignment: parameter properties already
// assign the constructor argument to `this.<name>` before the body runs.
// A body-level `this.x = x` immediately repeats that initialization.
type noUnnecessaryParameterPropertyAssignment struct{}

func (noUnnecessaryParameterPropertyAssignment) Name() string {
  return "typescript/no-unnecessary-parameter-property-assignment"
}
func (noUnnecessaryParameterPropertyAssignment) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindConstructor}
}
func (noUnnecessaryParameterPropertyAssignment) Check(ctx *Context, node *shimast.Node) {
  parameterProperties := map[string]bool{}
  for _, param := range node.Parameters() {
    name, ok := parameterPropertyName(param)
    if ok {
      parameterProperties[name] = true
    }
  }
  if len(parameterProperties) == 0 {
    return
  }
  body := node.Body()
  if body == nil || body.Kind != shimast.KindBlock {
    return
  }
  // The walk meets a statement before the member it writes.
  assigned := map[string]bool{}
  walkWithinThis(body, func(child *shimast.Node) {
    property, value, ok := thisPropertyAssignment(child)
    if ok && parameterProperties[property] && !assigned[property] && identifierText(value) == property &&
      runsOnceIn(child, body) && !writtenBefore(ctx, value) {
      ctx.Report(child, "This assignment repeats the constructor parameter property initialization.")
    }
    if member, ok := thisMember(child); ok && isWrittenReference(child) {
      assigned[member] = true
    }
  })
}

// runsOnceIn reports whether a statement runs at most once for each run of the
// block, in the order of the source: no loop and no function holds it.
func runsOnceIn(statement, block *shimast.Node) bool {
  for parent := statement.Parent; parent != block; parent = parent.Parent {
    switch parent.Kind {
    case shimast.KindBlock, shimast.KindIfStatement, shimast.KindLabeledStatement,
      shimast.KindTryStatement, shimast.KindCatchClause,
      shimast.KindSwitchStatement, shimast.KindCaseBlock, shimast.KindCaseClause, shimast.KindDefaultClause:
    default:
      return false
    }
  }
  return true
}

// writtenBefore reports whether the file writes, in front of the identifier, to
// the binding it reads.
func writtenBefore(ctx *Context, identifier *shimast.Node) bool {
  binding := lexicalScopesOf(ctx, identifier).bindingOf(identifier)
  if binding == nil {
    return false
  }
  for _, write := range writesTo(ctx, binding) {
    if write.End() <= identifier.Pos() {
      return true
    }
  }
  return false
}

// thisMember returns the name by which node reads or writes a member of `this`.
func thisMember(node *shimast.Node) (string, bool) {
  parts, ok := referenceMemberParts(node)
  if !ok || parts.staticKey == nil || parts.private || stripParens(parts.object).Kind != shimast.KindThisKeyword {
    return "", false
  }
  return *parts.staticKey, true
}

func parameterPropertyName(param *shimast.Node) (string, bool) {
  if param == nil || param.Kind != shimast.KindParameter {
    return "", false
  }
  if !isParameterProperty(param) {
    return "", false
  }
  decl := param.AsParameterDeclaration()
  if decl == nil {
    return "", false
  }
  name := identifierText(decl.Name())
  return name, name != ""
}

// isParameterProperty is the package's shared parameter-property predicate.
// The compiler's own mask is the source: a restated keyword list is what left
// `override` out of format/parameter-properties (#1131), and this predicate
// feeds six rules, so a restatement here would be five more chances at the same
// drift.
func isParameterProperty(param *shimast.Node) bool {
  return param != nil &&
    param.ModifierFlags()&shimast.ModifierFlagsParameterPropertyModifier != 0
}

// thisPropertyAssignment returns the member of `this` that a statement assigns
// and the value it assigns. A logical assignment stores the same value, or none.
func thisPropertyAssignment(stmt *shimast.Node) (property string, value *shimast.Node, ok bool) {
  if stmt == nil || stmt.Kind != shimast.KindExpressionStatement {
    return "", nil, false
  }
  expr := stripParens(stmt.Expression())
  if expr == nil || expr.Kind != shimast.KindBinaryExpression {
    return "", nil, false
  }
  binary := expr.AsBinaryExpression()
  switch binary.OperatorToken.Kind {
  case shimast.KindEqualsToken,
    shimast.KindBarBarEqualsToken,
    shimast.KindAmpersandAmpersandEqualsToken,
    shimast.KindQuestionQuestionEqualsToken:
  default:
    return "", nil, false
  }
  property, ok = thisMember(stripParens(binary.Left))
  return property, stripParens(binary.Right), ok
}

// preferEnumInitializers: every enum member should have an explicit
// initializer (avoids order-dependent values).
type preferEnumInitializers struct{}

func (preferEnumInitializers) Name() string { return "typescript/prefer-enum-initializers" }
func (preferEnumInitializers) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindEnumDeclaration}
}
func (preferEnumInitializers) Check(ctx *Context, node *shimast.Node) {
  decl := node.AsEnumDeclaration()
  if decl == nil || decl.Members == nil {
    return
  }
  for _, member := range decl.Members.Nodes {
    if member == nil {
      continue
    }
    em := member.AsEnumMember()
    if em != nil && em.Initializer == nil {
      ctx.Report(member, "Enum member should have an explicit initializer.")
    }
  }
}

// preferForOf: `for (let i = 0; i < arr.length; i++) { use(arr[i]) }`
// can be replaced with `for (const x of arr) { use(x); }` while the loop takes
// nothing from the counter but the element it reads.
type preferForOf struct{}

func (preferForOf) Name() string           { return "prefer-for-of" }
func (preferForOf) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindForStatement} }
func (preferForOf) Check(ctx *Context, node *shimast.Node) {
  loop := node.AsForStatement()
  if loop == nil || loop.Initializer == nil || loop.Condition == nil || loop.Incrementor == nil {
    return
  }
  // Initializer: `let i = 0` (single declarator with name `i`).
  init := loop.Initializer
  if init.Kind != shimast.KindVariableDeclarationList {
    return
  }
  list := init.AsVariableDeclarationList()
  if list == nil || list.Declarations == nil || len(list.Declarations.Nodes) != 1 {
    return
  }
  decl := list.Declarations.Nodes[0].AsVariableDeclaration()
  if decl == nil {
    return
  }
  counter := identifierText(decl.Name())
  if counter == "" {
    return
  }
  if numericLiteralText(decl.Initializer) != "0" {
    return
  }
  // Condition: `i < <something>.length`.
  if loop.Condition.Kind != shimast.KindBinaryExpression {
    return
  }
  cond := loop.Condition.AsBinaryExpression()
  if cond.OperatorToken.Kind != shimast.KindLessThanToken {
    return
  }
  if identifierText(cond.Left) != counter {
    return
  }
  if cond.Right == nil || cond.Right.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  rightAccess := cond.Right.AsPropertyAccessExpression()
  if rightAccess == nil || identifierText(rightAccess.Name()) != "length" {
    return
  }
  // Incrementor: `i++`, `++i`, `i += 1` or `i = i + 1`.
  if !isCounterIncrement(loop.Incrementor, counter) {
    return
  }
  if !onlyIndexes(ctx, loop, decl.Name(), rightAccess.Expression) {
    return
  }
  ctx.Report(node, "Prefer a 'for-of' loop instead of a 'for' loop with this simple iteration.")
}

// onlyIndexes reports whether every read of the counter outside the head of
// loop reads an element of array in its body. A write to the element, the
// counter as a number and a `var` read after the loop all need the counter.
func onlyIndexes(ctx *Context, loop *shimast.ForStatement, counter, array *shimast.Node) bool {
  scopes := lexicalScopesOf(ctx, counter)
  binding := scopes.bindingOf(counter)
  if binding == nil {
    return false
  }
  name := identifierText(counter)
  only := true
  forEachFileNode(ctx, shimast.KindIdentifier, func(node *shimast.Node) {
    if !only || identifierText(node) != name || !isValueReference(node) || scopes.bindingOf(node) != binding ||
      nodeHolds(loop.Condition, node) || nodeHolds(loop.Incrementor, node) {
      return
    }
    access := node.Parent
    only = access.Kind == shimast.KindElementAccessExpression &&
      access.AsElementAccessExpression().ArgumentExpression == node &&
      nodeHolds(loop.Statement, node) &&
      sameReferenceExpression(access.Expression(), array) &&
      !isWrittenReference(access)
  })
  return only
}

// isCounterIncrement reports whether node adds one to the identifier named
// counter. Used by prefer-for-of.
func isCounterIncrement(node *shimast.Node, counter string) bool {
  switch node.Kind {
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    if identifierText(binary.Left) != counter {
      return false
    }
    switch binary.OperatorToken.Kind {
    case shimast.KindPlusEqualsToken:
      return numericLiteralText(binary.Right) == "1"
    case shimast.KindEqualsToken:
      if binary.Right.Kind != shimast.KindBinaryExpression {
        return false
      }
      sum := binary.Right.AsBinaryExpression()
      return sum.OperatorToken.Kind == shimast.KindPlusToken &&
        (identifierText(sum.Left) == counter && numericLiteralText(sum.Right) == "1" ||
          numericLiteralText(sum.Left) == "1" && identifierText(sum.Right) == counter)
    }
  case shimast.KindPostfixUnaryExpression:
    post := node.AsPostfixUnaryExpression()
    return post != nil && post.Operator == shimast.KindPlusPlusToken && identifierText(post.Operand) == counter
  case shimast.KindPrefixUnaryExpression:
    pre := node.AsPrefixUnaryExpression()
    return pre != nil && pre.Operator == shimast.KindPlusPlusToken && identifierText(pre.Operand) == counter
  }
  return false
}

// preferFunctionType: an interface or an object type literal whose only member
// is a call signature is more readably written as a function type.
//
//  interface F { (x: number): string }   -> type F = (x: number) => string
//  let f: { (x: number): string }        -> let f: (x: number) => string
type preferFunctionType struct{}

func (preferFunctionType) Name() string { return "typescript/prefer-function-type" }
func (preferFunctionType) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindInterfaceDeclaration, shimast.KindTypeLiteral}
}
func (preferFunctionType) Check(ctx *Context, node *shimast.Node) {
  if node.Kind == shimast.KindTypeLiteral {
    literal := node.AsTypeLiteralNode()
    if literal != nil && literal.Members != nil && len(literal.Members.Nodes) == 1 &&
      literal.Members.Nodes[0].Kind == shimast.KindCallSignature {
      ctx.Report(node, "Type literal only has a call signature; use a function type instead.")
    }
    return
  }
  decl := node.AsInterfaceDeclaration()
  if decl == nil || decl.Members == nil || len(decl.Members.Nodes) != 1 {
    return
  }
  // Every function type extends `Function` anyway.
  if bases := interfaceBases(node); len(bases) > 1 ||
    len(bases) == 1 && identifierText(referencedTypeName(bases[0])) != "Function" {
    return
  }
  if mergesWithType(node) {
    return
  }
  member := decl.Members.Nodes[0]
  if member == nil || member.Kind != shimast.KindCallSignature {
    return
  }
  ctx.Report(node, "Interface only has a call signature; use 'type' alias and function type instead.")
}

// mergesWithType reports whether another interface or a class of the same block
// adds to the type that an interface declares. A type alias cannot be one part.
func mergesWithType(node *shimast.Node) bool {
  switch node.Parent.Kind {
  case shimast.KindSourceFile, shimast.KindModuleBlock, shimast.KindBlock:
  default:
    return false
  }
  name := identifierText(node.Name())
  for _, statement := range node.Parent.Statements() {
    if statement != node && identifierText(statement.Name()) == name &&
      (statement.Kind == shimast.KindInterfaceDeclaration || statement.Kind == shimast.KindClassDeclaration) {
      return true
    }
  }
  return false
}

// methodSignatureStyle: prefer function-property signatures over method
// shorthand in interfaces and type literals. This implements the default
// @typescript-eslint mode (`property`) as a diagnostic-only rule.
type methodSignatureStyle struct{}

func (methodSignatureStyle) Name() string { return "typescript/method-signature-style" }
func (methodSignatureStyle) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindMethodSignature}
}
func (methodSignatureStyle) Check(ctx *Context, node *shimast.Node) {
  if node.Parent == nil {
    return
  }
  switch node.Parent.Kind {
  case shimast.KindInterfaceDeclaration, shimast.KindTypeLiteral:
    ctx.Report(node, "Use a function-property signature instead of a method signature.")
  }
}

// preferNamespaceKeyword: `module Foo {}` (TS namespace via `module`
// keyword) → `namespace Foo {}`.
type preferNamespaceKeyword struct{}

func (preferNamespaceKeyword) Name() string { return "typescript/prefer-namespace-keyword" }
func (preferNamespaceKeyword) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindModuleDeclaration}
}
func (preferNamespaceKeyword) Check(ctx *Context, node *shimast.Node) {
  decl := node.AsModuleDeclaration()
  if decl == nil || decl.Name() == nil {
    return
  }
  if decl.Name().Kind == shimast.KindStringLiteral {
    return // ambient module: `declare module "fs" {}` is fine
  }
  // The parser gives `B` of `module A.B {}` the keyword of `A`.
  if decl.Keyword != shimast.KindModuleKeyword || node.Parent.Kind == shimast.KindModuleDeclaration {
    return
  }
  message := "Use 'namespace' instead of 'module' to declare custom TypeScript modules."
  start := keywordStart(ctx.File, node, "module")
  if start < 0 {
    ctx.Report(node, message)
    return
  }
  ctx.ReportFix(
    node,
    message,
    TextEdit{Pos: start, End: start + len("module"), Text: "namespace"},
  )
}

// tripleSlashReference: `/// <reference />` directives with a `path`, `types`
// or `lib`. Discouraged in modern code in favor of `import`.
type tripleSlashReference struct{}

func (tripleSlashReference) Name() string           { return "typescript/triple-slash-reference" }
func (tripleSlashReference) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (tripleSlashReference) Check(ctx *Context, node *shimast.Node) {
  if ctx.File == nil {
    return
  }
  for _, references := range [][]*shimast.FileReference{
    ctx.File.ReferencedFiles, ctx.File.TypeReferenceDirectives, ctx.File.LibReferenceDirectives,
  } {
    for _, ref := range references {
      ctx.ReportRange(ref.Pos(), ref.End(), "Do not use triple slash references for "+ref.FileName+".")
    }
  }
}

// noArrayDelete: `delete arr[0]` leaves a sparse hole. Use `splice`.
type noArrayDelete struct{}

func (noArrayDelete) Name() string { return "typescript/no-array-delete" }

// NeedsTypeChecker is what makes this rule correct rather than approximate.
// The construct it rejects and the construct it must leave alone are spelled
// identically — `delete target[key]` — and only the target's type tells them
// apart.
func (noArrayDelete) NeedsTypeChecker() bool { return true }
func (noArrayDelete) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindDeleteExpression} }
func (noArrayDelete) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  del := node.AsDeleteExpression()
  if del == nil || del.Expression == nil {
    return
  }
  target := stripParens(del.Expression)
  if target.Kind != shimast.KindElementAccessExpression {
    return
  }
  access := target.AsElementAccessExpression()
  if access == nil || access.Expression == nil || access.ArgumentExpression == nil {
    return
  }
  // The target's type is the whole question. `delete record[key]` on a
  // `Record<string, T>` or an index signature is the correct way to remove an
  // entry, while the same syntax on an array leaves a sparse hole. The
  // subscript's syntactic shape says nothing about which one this is: the rule
  // used to require a numeric literal or an identifier, which both reported
  // every `delete record[key]` and missed `delete array[next()]`.
  holder := ctx.Checker.GetTypeAtLocation(access.Expression)
  if holder == nil || !noForInArrayIsArrayLike(ctx.Checker, holder) {
    return
  }
  ctx.Report(node, "Using delete with an array expression is unsafe.")
}

// consistentTypeImports: `import { Foo } from "./types"` where Foo is
// only used as a type → `import type { Foo } from "./types"`.
//
// The file must use a name of the import as a type and none of its names as a
// value. A re-export counts as a value, because the syntax does not tell what
// it passes on. So does the type of a decorated signature, which
// `emitDecoratorMetadata` reads at run time, and a name that JSX of the file may
// have as its factory.
type consistentTypeImports struct{}

func (consistentTypeImports) Name() string { return "typescript/consistent-type-imports" }
func (consistentTypeImports) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindImportDeclaration}
}
func (consistentTypeImports) Check(ctx *Context, node *shimast.Node) {
  decl := node.AsImportDeclaration()
  if decl == nil || decl.ImportClause == nil {
    return
  }
  clause := decl.ImportClause.AsImportClause()
  if clause == nil {
    return
  }
  if clause.PhaseModifier == shimast.KindTypeKeyword {
    return // already `import type`.
  }
  uses := importedNameUses(ctx)
  used := false
  for _, name := range importedValueNames(clause) {
    use := uses[name]
    if use.value {
      return
    }
    used = used || use.typed
  }
  if used {
    ctx.Report(node, "All imports in the declaration are only used as types. Use `import type`.")
  }
}

// importedValueNames returns the local names an import clause binds, without
// those that carry a `type` modifier of their own.
func importedValueNames(clause *shimast.ImportClause) []string {
  var names []string
  if name := identifierText(clause.Name()); name != "" {
    names = append(names, name)
  }
  switch bindings := clause.NamedBindings; {
  case bindings == nil:
  case bindings.Kind == shimast.KindNamespaceImport:
    names = append(names, identifierText(bindings.Name()))
  case bindings.Kind == shimast.KindNamedImports:
    for _, specifier := range bindings.AsNamedImports().Elements.Nodes {
      if !specifier.AsImportSpecifier().IsTypeOnly {
        names = append(names, identifierText(specifier.Name()))
      }
    }
  }
  return names
}

type importedNameUsesKey struct{}

// importedNameUse tells how a file uses a name.
type importedNameUse struct {
  typed, value bool
}

// importedNameUses returns how the file uses each name it imports. The imports
// of a file share one table.
func importedNameUses(ctx *Context) map[string]importedNameUse {
  if cached, ok := ctx.fileValue(importedNameUsesKey{}); ok {
    return cached.(map[string]importedNameUse)
  }
  uses := map[string]importedNameUse{}
  forEachFileNode(ctx, shimast.KindImportDeclaration, func(node *shimast.Node) {
    if clause := node.AsImportDeclaration().ImportClause; clause != nil {
      for _, name := range importedValueNames(clause.AsImportClause()) {
        uses[name] = importedNameUse{}
      }
    }
  })
  forEachFileNode(ctx, shimast.KindIdentifier, func(node *shimast.Node) {
    name := identifierText(node)
    use, imported := uses[name]
    if !imported || use.value {
      return
    }
    switch {
    case namesType(node) && !emitsTypeMetadata(node):
      use.typed = true
    case namesType(node) || passesValueOn(node) || isValueReference(node):
      use.value = true
    }
    uses[name] = use
  })
  if len(uses) != 0 && fileHasNodeOf(ctx,
    shimast.KindJsxOpeningElement, shimast.KindJsxSelfClosingElement, shimast.KindJsxOpeningFragment) {
    // A classic JSX transform reads its factory, which no identifier shows and
    // only the compiler options name. It is `React` unless they say otherwise.
    // Any other factory is a name without a written use, or one that qualifies
    // the types of its library.
    for name, use := range uses {
      if name == "React" || !use.typed {
        uses[name] = importedNameUse{value: true}
      }
    }
    forEachFileNode(ctx, shimast.KindQualifiedName, func(node *shimast.Node) {
      name := identifierText(node.AsQualifiedName().Left)
      if _, imported := uses[name]; imported {
        uses[name] = importedNameUse{value: true}
      }
    })
  }
  ctx.setFileValue(importedNameUsesKey{}, uses)
  return uses
}

// namesType reports whether an identifier stands where only types are read:
// in a type, an `implements` clause or a computed key of a type.
func namesType(node *shimast.Node) bool {
  switch parent := node.Parent; parent.Kind {
  case shimast.KindTypeReference, shimast.KindTypeQuery:
    return true
  case shimast.KindQualifiedName:
    if parent.AsQualifiedName().Left != node {
      return false
    }
    for parent.Kind == shimast.KindQualifiedName {
      parent = parent.Parent
    }
    return parent.Kind != shimast.KindImportEqualsDeclaration
  case shimast.KindExpressionWithTypeArguments:
    clause := parent.Parent
    return clause.Kind == shimast.KindHeritageClause &&
      (clause.AsHeritageClause().Token == shimast.KindImplementsKeyword ||
        clause.Parent.Kind == shimast.KindInterfaceDeclaration)
  }
  if !isValueReference(node) {
    return false
  }
  for parent := node.Parent; parent != nil; parent = parent.Parent {
    switch parent.Kind {
    case shimast.KindTypeLiteral, shimast.KindInterfaceDeclaration:
      return true
    case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression,
      shimast.KindExpressionWithTypeArguments, shimast.KindHeritageClause,
      shimast.KindComputedPropertyName, shimast.KindPropertySignature, shimast.KindMethodSignature:
    default:
      return false
    }
  }
  return false
}

// passesValueOn reports whether an identifier hands an import to another name:
// `export { a }` or `import b = a.c`.
func passesValueOn(node *shimast.Node) bool {
  parent := node.Parent
  switch parent.Kind {
  case shimast.KindExportSpecifier:
    declaration := parent.Parent.Parent.AsExportDeclaration()
    return declaration.ModuleSpecifier == nil && parent.PropertyNameOrName() == node
  case shimast.KindImportEqualsDeclaration:
    return parent.AsImportEqualsDeclaration().ModuleReference == node
  case shimast.KindQualifiedName:
    return parent.AsQualifiedName().Left == node
  }
  return false
}

// emitsTypeMetadata reports whether node belongs to the signature of a
// decorated class member or of the constructor of a decorated class.
func emitsTypeMetadata(node *shimast.Node) bool {
  for ; node != nil; node = node.Parent {
    switch node.Kind {
    case shimast.KindBlock:
      return false
    case shimast.KindPropertyDeclaration, shimast.KindMethodDeclaration, shimast.KindGetAccessor,
      shimast.KindSetAccessor, shimast.KindConstructor:
      if hasModifier(node, shimast.KindDecorator) ||
        node.Kind == shimast.KindConstructor && hasModifier(node.Parent, shimast.KindDecorator) {
        return true
      }
      if node.Kind == shimast.KindPropertyDeclaration {
        return false
      }
      for _, parameter := range node.Parameters() {
        if hasModifier(parameter, shimast.KindDecorator) {
          return true
        }
      }
      return false
    }
  }
  return false
}

// noEmptyObjectType: `type Foo = {}`. Every value but null and undefined
// satisfies `{}`. `interface Foo {}` belongs to typescript/no-empty-interface.
type noEmptyObjectType struct{}

func (noEmptyObjectType) Name() string           { return "typescript/no-empty-object-type" }
func (noEmptyObjectType) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindTypeLiteral} }
func (noEmptyObjectType) Check(ctx *Context, node *shimast.Node) {
  lit := node.AsTypeLiteralNode()
  if lit == nil || lit.Members == nil {
    return
  }
  // `T & {}` is the way to take null and undefined out of T.
  if len(lit.Members.Nodes) == 0 && node.Parent.Kind != shimast.KindIntersectionType {
    ctx.Report(node, "The `{}` type is generally not what's intended; consider `Record<string, unknown>` or `unknown`.")
  }
}

// arrayType: `Array<T>` vs `T[]`. ESLint default mode prefers `T[]`.
type arrayType struct{}

func (arrayType) Name() string           { return "typescript/array-type" }
func (arrayType) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindTypeReference} }
func (arrayType) Check(ctx *Context, node *shimast.Node) {
  ref := node.AsTypeReferenceNode()
  if ref == nil || ref.TypeName == nil || isHeritageType(node) {
    return
  }
  name := identifierText(ref.TypeName)
  if name != "Array" && name != "ReadonlyArray" {
    return
  }
  if ref.TypeArguments == nil || len(ref.TypeArguments.Nodes) != 1 || scopeShadowsGlobalType(node, name) {
    return
  }
  if name == "Array" {
    ctx.Report(node, "Use 'T[]' instead of 'Array<T>'.")
  } else {
    ctx.Report(node, "Use 'readonly T[]' instead of 'ReadonlyArray<T>'.")
  }
}

// consistentIndexedObjectStyle: `{ [key: string]: T }` vs
// `Record<string, T>`. ESLint default prefers `Record`, also to an interface
// with nothing else and to a mapped type that does not read its key. A type that
// refers to itself keeps its form: `type A = Record<string, A>` is an error.
type consistentIndexedObjectStyle struct{}

func (consistentIndexedObjectStyle) Name() string {
  return "typescript/consistent-indexed-object-style"
}
func (consistentIndexedObjectStyle) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindTypeLiteral, shimast.KindInterfaceDeclaration, shimast.KindMappedType}
}
func (consistentIndexedObjectStyle) Check(ctx *Context, node *shimast.Node) {
  if node.Kind == shimast.KindMappedType {
    if mapsEveryKeyAlike(node.AsMappedTypeNode()) && !refersToOwnAlias(ctx, node) {
      ctx.Report(node, "A mapped type that does not read its key is preferred to be a Record type.")
    }
    return
  }
  members := containerMembers(node)
  if len(members) != 1 || members[0].Kind != shimast.KindIndexSignature {
    return
  }
  // An alias can neither extend a type nor merge with another declaration.
  if node.Kind == shimast.KindInterfaceDeclaration && (len(interfaceBases(node)) != 0 || mergesWithType(node)) {
    return
  }
  if !refersToOwnAlias(ctx, node) {
    ctx.Report(node, "An index signature is preferred to be a Record type.")
  }
}

// mapsEveryKeyAlike reports whether a mapped type gives every key one type, as
// `Record` does. One over `keyof T` also keeps the modifiers of T.
func mapsEveryKeyAlike(mapped *shimast.MappedTypeNode) bool {
  parameter := mapped.TypeParameter.AsTypeParameterDeclaration()
  if mapped.Type == nil || mapped.NameType != nil || parameter.Constraint == nil {
    return false
  }
  keys := preferAsConstUnwrapType(parameter.Constraint)
  if keys.Kind == shimast.KindTypeOperator && keys.AsTypeOperatorNode().Operator == shimast.KindKeyOfKeyword {
    return false
  }
  key, read := identifierText(parameter.Name()), false
  walkDescendants(mapped.Type, func(child *shimast.Node) {
    read = read || identifierText(child) == key
  })
  return !read
}

// refersToOwnAlias reports whether a type refers to the type alias around it,
// itself or through other aliases of the file. An interface stands for the alias
// that would replace it.
func refersToOwnAlias(ctx *Context, node *shimast.Node) bool {
  alias := node
  for alias != nil && alias.Kind != shimast.KindTypeAliasDeclaration &&
    (alias != node || alias.Kind != shimast.KindInterfaceDeclaration) {
    alias = alias.Parent
  }
  if alias == nil {
    return false
  }
  own := identifierText(alias.Name())
  followed := map[string]bool{}
  var refers func(*shimast.Node) bool
  refers = func(child *shimast.Node) bool {
    if child.Kind != shimast.KindTypeReference {
      return child.ForEachChild(refers)
    }
    name := identifierText(child.AsTypeReferenceNode().TypeName)
    if name == own {
      return true
    }
    if name != "" && !followed[name] {
      followed[name] = true
      found := false
      forEachFileNode(ctx, shimast.KindTypeAliasDeclaration, func(other *shimast.Node) {
        found = found || identifierText(other.Name()) == name && refers(other.AsTypeAliasDeclaration().Type)
      })
      if found {
        return true
      }
    }
    return child.ForEachChild(refers)
  }
  return refers(node)
}

// no-explicit-any-rest-parameter — keeping this distinct from
// noExplicitAny: rest parameters typed `...args: any[]` are common
// enough that users want to allow them; this rule lets them ban that
// shape specifically.
//
// (Skipped: too narrow / overlaps with no-explicit-any.)

// banTslintComment: `// tslint:disable` and `/* tslint:enable */`. tslint is
// dead; its directives should be cleaned up. Prose that names it is no directive.
type banTslintComment struct{}

func (banTslintComment) Name() string           { return "typescript/ban-tslint-comment" }
func (banTslintComment) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (banTslintComment) Check(ctx *Context, node *shimast.Node) {
  if ctx.File == nil {
    return
  }
  text := ctx.File.Text()
  if !strings.Contains(text, "tslint:") {
    return
  }
  forEachFileComment(ctx, func(_ shimast.Kind, pos, end int) {
    body := strings.TrimLeft(text[pos+2:end], " \t\r\n")
    if strings.HasPrefix(body, "tslint:enable") || strings.HasPrefix(body, "tslint:disable") {
      ctx.ReportRange(pos, end, "tslint comment detected.")
    }
  })
}

// adjacentOverloadSignatures: function/method overloads must be
// declared next to each other. ESLint catches the visual confusion
// when overloads are interleaved with other members.
type adjacentOverloadSignatures struct{}

func (adjacentOverloadSignatures) Name() string { return "typescript/adjacent-overload-signatures" }
func (adjacentOverloadSignatures) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindInterfaceDeclaration, shimast.KindTypeLiteral, shimast.KindClassDeclaration, shimast.KindClassExpression, shimast.KindModuleBlock, shimast.KindSourceFile}
}
func (adjacentOverloadSignatures) Check(ctx *Context, node *shimast.Node) {
  seen := map[overload]bool{}
  // The zero overload stands for a member that is none.
  previous := overload{}
  for _, member := range containerMembers(node) {
    current := overloadOf(ctx.File, member)
    if current != (overload{}) {
      if seen[current] && current != previous {
        ctx.Report(member, "All "+current.name+" signatures should be adjacent.")
      }
      seen[current] = true
    }
    previous = current
  }
}

// containerMembers returns the direct child member/statement list of a
// container node (interface, type literal, class, module block, or source
// file). Returns nil for node kinds that don't have member lists.
func containerMembers(node *shimast.Node) []*shimast.Node {
  switch node.Kind {
  case shimast.KindInterfaceDeclaration:
    decl := node.AsInterfaceDeclaration()
    if decl != nil && decl.Members != nil {
      return decl.Members.Nodes
    }
  case shimast.KindTypeLiteral:
    lit := node.AsTypeLiteralNode()
    if lit != nil && lit.Members != nil {
      return lit.Members.Nodes
    }
  case shimast.KindClassDeclaration:
    decl := node.AsClassDeclaration()
    if decl != nil && decl.Members != nil {
      return decl.Members.Nodes
    }
  case shimast.KindClassExpression:
    decl := node.AsClassExpression()
    if decl != nil && decl.Members != nil {
      return decl.Members.Nodes
    }
  case shimast.KindModuleBlock:
    mb := node.AsModuleBlock()
    if mb != nil && mb.Statements != nil {
      return mb.Statements.Nodes
    }
  case shimast.KindSourceFile:
    f := node.AsSourceFile()
    if f != nil && f.Statements != nil {
      return f.Statements.Nodes
    }
  }
  return nil
}

// overload is what the signatures of one overloaded member share.
type overload struct {
  name   string
  kind   shimast.Kind
  static bool
}

// overloadOf returns the overload that member is a signature of, or the zero
// value when it is none. `a`, `"a"` and `["a"]` name one member; a computed name
// that is no literal stands for itself by its text.
func overloadOf(file *shimast.SourceFile, member *shimast.Node) overload {
  switch member.Kind {
  case shimast.KindMethodSignature, shimast.KindMethodDeclaration, shimast.KindFunctionDeclaration:
    if member.Name() == nil {
      return overload{}
    }
    name := staticPropertyKey(file, member.Name())
    if name == "" {
      name = nodeText(file, member.Name())
    }
    return overload{name, member.Kind, member.ModifierFlags()&shimast.ModifierFlagsStatic != 0}
  case shimast.KindCallSignature:
    return overload{name: "call", kind: member.Kind}
  case shimast.KindConstructSignature:
    return overload{name: "new", kind: member.Kind}
  }
  return overload{}
}

func init() {
  Register(noConfusingNonNullAssertion{})
  Register(noDuplicateEnumValues{})
  Register(noMixedEnums{})
  Register(noExtraNonNullAssertion{})
  Register(noNonNullAssertedOptionalChain{})
  Register(noMisusedNew{})
  Register(noUnnecessaryParameterPropertyAssignment{})
  Register(preferEnumInitializers{})
  Register(preferForOf{})
  Register(preferFunctionType{})
  Register(methodSignatureStyle{})
  Register(preferNamespaceKeyword{})
  Register(tripleSlashReference{})
  Register(noArrayDelete{})
  Register(consistentTypeImports{})
  Register(noEmptyObjectType{})
  Register(arrayType{})
  Register(consistentIndexedObjectStyle{})
  Register(banTslintComment{})
  Register(adjacentOverloadSignatures{})
}
