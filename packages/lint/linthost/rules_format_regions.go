package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// lineRegion is the text that one node lays out itself: what stands behind its
// `=`, `=>` or `return`, or between the parentheses of its head.
type lineRegion struct {
  start, end int
  // tail is where the text ends that has to fit on the line behind end, or zero
  // for the end of the line.
  tail int
  // shift is added to the indentation of the line.
  shift int
  // chain is the chain that the region prints, or nil.
  chain *shimast.Node
  // print returns the text of the region. It is not covered when the region
  // leaves the line to the value inside.
  print func(*PrintContext) (Doc, bool)
}

// region returns the edit that breaks a line of node, or nil when the line fits
// or another layout comes first. An edit only adds breaks, because a chain or a
// value that an author broke stays broken (#2125).
func (l *lineLayouts) region(node *shimast.Node) *TextEdit {
  switch node.Kind {
  case shimast.KindVariableDeclaration, shimast.KindPropertyDeclaration, shimast.KindBinaryExpression,
    shimast.KindArrowFunction, shimast.KindReturnStatement, shimast.KindThrowStatement,
    shimast.KindIfStatement, shimast.KindWhileStatement, shimast.KindDoStatement, shimast.KindSwitchStatement:
    return answerOnce(l, l.regions, node, func() *TextEdit { return l.findRegion(node) })
  }
  return nil
}

func (l *lineLayouts) findRegion(node *shimast.Node) *TextEdit {
  file, src := l.ctx.File, l.ctx.File.Text()
  region := l.regionOf(node)
  if region.print == nil {
    return nil
  }
  columns := lineColumnsOf(l.ctx, l.opts.TabWidth)
  if region.tail == 0 {
    region.tail = l.textEnd(node, region.end)
  }
  if spansLines(file, region.start, region.tail) || columns.at(region.tail) <= l.opts.PrintWidth ||
    !l.keepsLine(node) || l.belowReflow(node) || l.waits(node) || keepsTokens(file, region.chain) {
    return nil
  }
  ctx := NewPrintContext(file, l.opts)
  ctx.coveredOnly = true
  ctx.angles = &l.angles
  doc, covered := region.print(ctx)
  l.steps += ctx.printed
  if !covered {
    return nil
  }
  opts, tail := l.opts, src[region.end:region.tail]
  opts.StartingColumn = columns.at(region.start)
  opts.BaseIndent = lineLeadingIndent(file, region.start, opts.TabWidth) + region.shift
  text := strings.TrimSuffix(Print(Concat(doc, Text(tail)), opts), tail)
  if text == src[region.start:region.end] {
    return nil
  }
  return &TextEdit{Pos: region.start, End: region.end, Text: text}
}

func (l *lineLayouts) regionOf(node *shimast.Node) lineRegion {
  switch node.Kind {
  case shimast.KindVariableDeclaration, shimast.KindPropertyDeclaration:
    return l.valueRegion(node, node.Name())
  case shimast.KindBinaryExpression:
    if !isChain(node) {
      return l.valueRegion(node, node.AsBinaryExpression().Left)
    }
    return l.chainRegion(node)
  case shimast.KindArrowFunction:
    return l.bodyRegion(node)
  case shimast.KindReturnStatement, shimast.KindThrowStatement:
    return l.returnRegion(node)
  }
  return l.headRegion(node)
}

// keepsTokens reports whether a chain holds what its printer has no place for: a
// comment, or JSX, which needs parentheses. Such a chain breaks between tokens.
func keepsTokens(file *shimast.SourceFile, chain *shimast.Node) bool {
  if chain == nil {
    return false
  }
  start := shimscanner.SkipTrivia(file.Text(), chain.Pos())
  gaps := commentGaps{file: file, cursor: start}
  return gaps.commentAround(chain) || gapHasComment(file.Text(), gaps.cursor, chain.End()) || holdsJsx(chain)
}

// keepsLine reports whether the line that node breaks keeps its place in this
// pass. A statement behind another one or behind a head moves first.
func (l *lineLayouts) keepsLine(node *shimast.Node) bool {
  parent := node.Parent
  if parent == nil {
    return false
  }
  return answerOnce(l, l.placed, node, func() bool {
    switch {
    case parent.Kind == shimast.KindLabeledStatement,
      parent.Kind == shimast.KindIfStatement && parent.AsIfStatement().ElseStatement == node && node.Kind == shimast.KindIfStatement:
      return l.keepsLine(parent)
    case node.Kind >= shimast.KindFirstStatement && node.Kind <= shimast.KindLastStatement,
      node.Kind == shimast.KindExportAssignment, node.Kind == shimast.KindPropertyDeclaration,
      node.Kind == shimast.KindEnumMember, node.Kind == shimast.KindParameter, node.Kind == shimast.KindBindingElement:
      src := l.ctx.File.Text()
      return beginsLine(l.ctx.File, leadingCommentOnLine(src, node.Pos(), shimscanner.SkipTrivia(src, node.Pos())))
    }
    return l.keepsLine(parent)
  })
}

// chainRegion lays out a chain in its place, for every parent that does not lay
// it out itself.
func (l *lineLayouts) chainRegion(node *shimast.Node) lineRegion {
  src, parent := l.ctx.File.Text(), syntaxParent(node)
  if parent == nil || parent.Kind == shimast.KindBinaryExpression && assignedValue(parent) != skipParents(node) {
    return lineRegion{}
  }
  start, place := shimscanner.SkipTrivia(src, node.Pos()), chainPlaceOf(node)
  own := beginsLine(l.ctx.File, start)
  if !own && (place == chainInHead || parent.Kind == shimast.KindForStatement) {
    return lineRegion{} // The head breaks first.
  }
  return lineRegion{start: start, end: node.End(), chain: node, print: func(ctx *PrintContext) (Doc, bool) {
    doc, covered := PrintNode(ctx, node)
    if own || place == chainIndented || place == chainInParens || keepsRightSide(node) {
      return Group(doc), covered
    }
    return Indent(ctx.indentUnit(), doc), covered
  }}
}

// returnRegion encloses a returned or thrown chain in parentheses. Without them a
// break behind `return` would end the statement.
func (l *lineLayouts) returnRegion(node *shimast.Node) lineRegion {
  src, value := l.ctx.File.Text(), node.Expression()
  if value == nil {
    return lineRegion{}
  }
  start, chain := shimscanner.SkipTrivia(src, value.Pos()), withoutParens(src, value)
  if !isChain(chain) || gapHasComment(src, value.Pos(), start) {
    return lineRegion{}
  }
  return lineRegion{start: start, end: value.End(), chain: chain, print: func(ctx *PrintContext) (Doc, bool) {
    doc, covered := PrintNode(ctx, chain)
    return Concat(Text("("), Indent(ctx.indentUnit(), Hardline(), doc), Hardline(), Text(")")), covered
  }}
}

// headRegion lays out the condition of a statement. Its parentheses break when
// the head does not fit through the brace behind it.
func (l *lineLayouts) headRegion(node *shimast.Node) lineRegion {
  src, test := l.ctx.File.Text(), node.Expression()
  closing := shimscanner.SkipTrivia(src, test.End())
  if src[test.Pos()-1] != '(' || closing >= len(src) || src[closing] != ')' ||
    gapHasComment(src, test.Pos(), shimscanner.SkipTrivia(src, test.Pos())) || gapHasComment(src, test.End(), closing) {
    return lineRegion{}
  }
  region := lineRegion{start: test.Pos(), end: closing, tail: closing + 1}
  bare := withoutParens(src, test)
  if isChain(bare) {
    region.chain = bare
  }
  var body *shimast.Node
  switch node.Kind {
  case shimast.KindIfStatement:
    body = node.AsIfStatement().ThenStatement
  case shimast.KindWhileStatement:
    body = node.AsWhileStatement().Statement
  case shimast.KindSwitchStatement:
    body = node.AsSwitchStatement().CaseBlock
  case shimast.KindDoStatement:
    // format/brace-continuation places the keyword first.
    clause := node.AsDoStatement().Statement
    keyword := shimscanner.SkipTrivia(src, clause.End())
    if beginsLine(l.ctx.File, keyword) == (clause.Kind == shimast.KindBlock) && !gapHasComment(src, clause.End(), keyword) {
      return lineRegion{}
    }
    region.tail = 0
  }
  if body != nil && (body.Kind == shimast.KindBlock || body.Kind == shimast.KindCaseBlock) &&
    !spansLines(l.ctx.File, closing, shimscanner.SkipTrivia(src, body.Pos())) {
    region.tail = blockHeadEnd(src, body)
  }
  region.print = func(ctx *PrintContext) (Doc, bool) {
    doc, covered := PrintNode(ctx, bare)
    return Group(Indent(ctx.indentUnit(), Softline(), doc), Softline()), covered
  }
  return region
}

// bodyRegion moves the expression that an arrow function returns behind the
// arrow. Curried functions break between their signatures instead, and the
// remaining bodies break inside brackets of their own.
func (l *lineLayouts) bodyRegion(node *shimast.Node) lineRegion {
  src, body := l.ctx.File.Text(), node.Body()
  arrow := node.AsArrowFunction().EqualsGreaterThanToken
  if outer := node.Parent; outer.Kind == shimast.KindArrowFunction && outer.Body() == node ||
    len(l.signature(node).edits) > 0 || gapHasComment(src, arrow.End(), shimscanner.SkipTrivia(src, body.Pos())) {
    return lineRegion{}
  }
  bare := withoutParens(src, body)
  region := lineRegion{start: arrow.End(), end: body.End()}
  if isChain(bare) {
    region.chain = bare
  } else if !movesBehindArrow(bare) {
    return lineRegion{}
  }
  region.print = func(ctx *PrintContext) (Doc, bool) {
    doc, covered := printBehindArrow(ctx, body, bare)
    return Group(doc), covered
  }
  return region
}

// movesBehindArrow reports the bodies that begin a line of their own once the
// function is too long for one.
func movesBehindArrow(body *shimast.Node) bool {
  switch body.Kind {
  case shimast.KindCallExpression, shimast.KindNewExpression, shimast.KindConditionalExpression,
    shimast.KindIdentifier, shimast.KindThisKeyword, shimast.KindStringLiteral,
    shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression, shimast.KindNonNullExpression,
    shimast.KindPrefixUnaryExpression, shimast.KindAwaitExpression, shimast.KindTypeOfExpression, shimast.KindVoidExpression:
    return true
  }
  return isPrintedCast(body)
}

// assignedValue returns the value that a declaration or an assignment lays out
// behind its operator, or nil. An assignment does so as a statement, also as the
// second one of two. A longer run of assignments, a destructuring one and the
// declaration in the head of a loop have layouts of their own.
func assignedValue(node *shimast.Node) *shimast.Node {
  switch node.Kind {
  case shimast.KindVariableDeclaration:
    if list := node.Parent; list.Kind == shimast.KindVariableDeclarationList && list.Parent.Kind == shimast.KindVariableStatement {
      return node.Initializer()
    }
  case shimast.KindPropertyDeclaration:
    return node.Initializer()
  case shimast.KindBinaryExpression:
    if !isAssignment(node) || isAssignment(node.AsBinaryExpression().Right) {
      return nil
    }
    holder := node.Parent
    if isAssignment(holder) && holder.AsBinaryExpression().Right == node {
      holder = holder.Parent
    }
    switch node.AsBinaryExpression().Left.Kind {
    case shimast.KindArrayLiteralExpression, shimast.KindObjectLiteralExpression:
      return nil
    }
    if holder.Kind == shimast.KindExpressionStatement ||
      holder == node.Parent && holder.Kind == shimast.KindVariableDeclaration && assignedValue(holder) == node {
      return node.AsBinaryExpression().Right
    }
  }
  return nil
}

func isAssignment(node *shimast.Node) bool {
  return node.Kind == shimast.KindBinaryExpression && isAssignmentOperator(node.AsBinaryExpression().OperatorToken.Kind)
}

// ownsAssigned reports whether child is the right side of an assignment whose
// layout is known, so that a node in it may break by itself.
func ownsAssigned(assignment, child *shimast.Node) bool {
  if !isAssignment(assignment) {
    return false
  }
  return assignedValue(assignment) == child ||
    assignment.AsBinaryExpression().Right == child && isAssignment(child) && assignedValue(child) != nil
}

// valueRegion lays out the value behind an operator, whose left side is name.
func (l *lineLayouts) valueRegion(node, name *shimast.Node) lineRegion {
  file, src, value := l.ctx.File, l.ctx.File.Text(), assignedValue(node)
  if value == nil || isJSDocGraft(value) || gapHasComment(src, value.Pos(), shimscanner.SkipTrivia(src, value.Pos())) {
    return lineRegion{}
  }
  region := lineRegion{start: value.Pos(), end: value.End()}
  var typ *shimast.Node
  if node.Kind != shimast.KindBinaryExpression {
    typ = node.Type()
  }
  if typ != nil && isJSDocGraft(typ) {
    typ = nil
  }
  if isPattern(name) && (isComplexPattern(name) || l.patternBreaks(name) != nil) ||
    typ != nil && (isComplexType(typ) || l.breaksInside(typ)) {
    return lineRegion{}
  }
  if node.Kind == shimast.KindVariableDeclaration {
    // Declarations on one line would change each other's columns.
    declarations := node.Parent.AsVariableDeclarationList().Declarations.Nodes
    index := slices.Index(declarations, node)
    if index > 0 && !spansLines(file, declarations[index-1].End(), shimscanner.SkipTrivia(src, node.Pos())) ||
      index+1 < len(declarations) && !spansLines(file, node.End(), shimscanner.SkipTrivia(src, declarations[index+1].Pos())) {
      return lineRegion{}
    }
    if index == 0 && len(declarations) > 1 {
      region.shift = l.opts.TabWidth
    }
  }
  bare := withoutParens(src, value)
  if isChain(bare) {
    region.chain = bare
  }
  region.print = func(ctx *PrintContext) (Doc, bool) {
    layout := valueLayoutOf(ctx, bare, false)
    if layout == valueStays {
      return Doc{}, false
    }
    doc, covered := PrintNode(ctx, bare)
    columns := lineColumnsOf(l.ctx, l.opts.TabWidth)
    behind := Text(src[region.end:l.textEnd(node, region.end)])
    if layout == valueFlows && restFits(
      []printFrame{{mode: modeBreak, doc: behind}, {mode: modeBreak, doc: doc}},
      l.opts.PrintWidth-columns.at(region.start)-1,
    ) {
      // The value breaks beside the operator, which is up to the value itself.
      return Concat(Text(" "), doc), covered && isChain(bare)
    }
    return Indent(ctx.indentUnit(), Hardline(), doc), covered
  }
  return region
}

// isComplexType ports hasComplexTypeAnnotation: behind such a type the value
// stays, because the type breaks better.
func isComplexType(typ *shimast.Node) bool {
  arguments := func(typ *shimast.Node) []*shimast.Node {
    if typ.Kind != shimast.KindTypeReference || typ.AsTypeReferenceNode().TypeArguments == nil {
      return nil
    }
    return typ.AsTypeReferenceNode().TypeArguments.Nodes
  }
  list := arguments(typ)
  return len(list) > 1 && slices.ContainsFunc(list, func(argument *shimast.Node) bool {
    return argument.Kind == shimast.KindConditionalType || len(arguments(argument)) > 0
  })
}

// breaksInside reports whether a signature in a type breaks now.
func (l *lineLayouts) breaksInside(typ *shimast.Node) bool {
  return typ.FunctionLikeData() != nil && len(l.signature(typ).edits) > 0 || typ.ForEachChild(l.breaksInside)
}
