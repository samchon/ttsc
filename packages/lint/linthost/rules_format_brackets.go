package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// lineSplitter collects the breaks of one node that keeps its tokens. The new
// lines hang from the line that holds the node's first byte.
type lineSplitter struct {
  node       *shimast.Node
  layouts    *lineLayouts
  ctx        *Context
  src        string
  columns    *lineColumns
  start, end int
  width      int
  tabWidth   int

  newline, continuation string
  edits                 []TextEdit
}

// lineLayouts keeps what one walk of a file decided about its nodes. A node waits
// for every node around it, so asking anew for each of them would cost the square
// of the nesting or more. Each question is answered once per node instead.
type lineLayouts struct {
  ctx  *Context
  opts PrintOptions

  waiting    map[*shimast.Node]bool
  reflowed   map[*shimast.Node]bool
  forced     map[*shimast.Node]bool
  enclosing  map[*shimast.Node]*shimast.Node
  patterns   map[*shimast.Node][]int
  signatures map[*shimast.Node]*lineSplitter
  placed     map[*shimast.Node]bool
  regions    map[*shimast.Node]*TextEdit
  statements map[*shimast.Node]statementLine
  // shared holds the statements that share a line until format/statement-split and
  // format/indent part them. It is nil before the first question.
  shared map[*shimast.Node]statementLine
  angles angleBrackets
  // steps counts the nodes looked at to find the answers, and those laid out.
  steps int
}

type lineLayoutsKey struct{ opts PrintOptions }

// lineLayoutsOf returns the answers that the visits of one file walk share.
func lineLayoutsOf(ctx *Context, opts PrintOptions) *lineLayouts {
  key := lineLayoutsKey{opts}
  if cached, ok := ctx.fileValue(key); ok {
    return cached.(*lineLayouts)
  }
  layouts := &lineLayouts{
    ctx: ctx, opts: opts,
    waiting:    map[*shimast.Node]bool{},
    reflowed:   map[*shimast.Node]bool{},
    forced:     map[*shimast.Node]bool{},
    enclosing:  map[*shimast.Node]*shimast.Node{},
    patterns:   map[*shimast.Node][]int{},
    signatures: map[*shimast.Node]*lineSplitter{},
    placed:     map[*shimast.Node]bool{},
    regions:    map[*shimast.Node]*TextEdit{},
    statements: map[*shimast.Node]statementLine{},
  }
  ctx.setFileValue(key, layouts)
  return layouts
}

// answerOnce returns the known answer for node, or finds and keeps it.
func answerOnce[T any](l *lineLayouts, known map[*shimast.Node]T, node *shimast.Node, find func() T) T {
  if answer, ok := known[node]; ok {
    return answer
  }
  l.steps++
  answer := find()
  known[node] = answer
  return answer
}

// line returns a splitter for the text of node, which begins at start.
func (l *lineLayouts) line(node *shimast.Node, start int) *lineSplitter {
  return &lineSplitter{
    node: node, layouts: l, ctx: l.ctx, src: l.ctx.File.Text(), columns: lineColumnsOf(l.ctx, l.opts.TabWidth),
    start: start, end: node.End(), width: l.opts.PrintWidth, tabWidth: l.opts.TabWidth,
  }
}

// indent returns the column from which the new lines hang.
func (s *lineSplitter) indent() int {
  return hangingIndent(s.ctx.File, s.node, s.start, s.tabWidth)
}

// statementLine says how a statement shares its line. Each one gets a line of its
// own in this pass, and a break that is measured on the shared line would stay.
type statementLine struct {
  // moves is set while something stands in front of the statement.
  moves bool
  // end is where the statement ends when something behind it moves, or zero.
  end int
}

// statementLineOf returns how the statement around node shares its line.
func (l *lineLayouts) statementLineOf(node *shimast.Node) statementLine {
  parent := node.Parent
  if parent == nil {
    return statementLine{}
  }
  return answerOnce(l, l.statements, node, func() statementLine {
    switch parent.Kind {
    case shimast.KindSourceFile, shimast.KindBlock, shimast.KindModuleBlock, shimast.KindCaseClause, shimast.KindDefaultClause:
      return l.sharedLines()[node]
    case shimast.KindVariableDeclarationList:
      // A declarator that shares its line gets one of its own as well.
      declarators := severalDeclarators(parent.Parent)
      if declaratorsPart(l.ctx.File, lineColumnsOf(l.ctx, l.opts.TabWidth), l.opts.PrintWidth, declarators) &&
        sharesDeclaratorLine(l.ctx.File, declarators, node) {
        return statementLine{moves: true}
      }
    }
    return l.statementLineOf(parent)
  })
}

func (l *lineLayouts) sharedLines() map[*shimast.Node]statementLine {
  if l.shared != nil {
    return l.shared
  }
  l.shared = map[*shimast.Node]statementLine{}
  eachStatementSplit(l.ctx, func(list statementList, index, _, _ int) {
    moved := list.statements[index]
    l.shared[moved] = statementLine{moves: true, end: l.shared[moved].end}
    if index > 0 {
      before := list.statements[index-1]
      l.shared[before] = statementLine{moves: l.shared[before].moves, end: before.End()}
    }
  })
  src := l.ctx.File.Text()
  for _, list := range sourceLayoutOf(l.ctx).lists {
    last := list.statements[len(list.statements)-1]
    if brace := shimscanner.SkipTrivia(src, last.End()); brace < len(src) && src[brace] == '}' && !spansLines(l.ctx.File, last.End(), brace) {
      l.shared[last] = statementLine{moves: l.shared[last].moves, end: last.End()}
    }
  }
  return l.shared
}

// textEnd is lineColumns.textEnd for the text behind node, without the statements
// and the brace that leave its line in this pass.
func (l *lineLayouts) textEnd(node *shimast.Node, end int) int {
  columns := lineColumnsOf(l.ctx, l.opts.TabWidth)
  tail := columns.textEnd(end)
  if columns.at(tail) > l.opts.PrintWidth {
    if statement := l.statementLineOf(node).end; statement >= end {
      return min(tail, statement)
    }
  }
  return tail
}

// belowReflow is hasReflowAncestor for the nodes that the rule breaks itself. A
// template and JSX keep their lines as well.
func (l *lineLayouts) belowReflow(node *shimast.Node) bool {
  if node.Parent == nil {
    return false
  }
  return answerOnce(l, l.reflowed, node, func() bool {
    switch kind := node.Parent.Kind; {
    case isReflowKind(kind), kind == shimast.KindTemplateExpression, kind == shimast.KindJsxExpression:
      return true
    }
    return l.belowReflow(node.Parent)
  })
}

// spansLines reports whether a line ends between two places.
func spansLines(file *shimast.SourceFile, from, to int) bool {
  return lineStartOffset(file, from) != lineStartOffset(file, to)
}

// beginsLine reports whether only blanks stand in front of pos on its line.
func beginsLine(file *shimast.SourceFile, pos int) bool {
  src, first := file.Text(), lineStartOffset(file, pos)
  for first < pos && (src[first] == ' ' || src[first] == '\t') {
    first++
  }
  return first == pos
}

// overflows reports whether the text up to end stands on the node's first line
// and passes the width.
func (s *lineSplitter) overflows(end int) bool {
  return end > s.start && end <= len(s.src) &&
    lineStartOffset(s.ctx.File, end) == lineStartOffset(s.ctx.File, s.start) &&
    s.columns.at(end) > s.width
}

// split breaks the line at pos. A place that a comment or a line break follows
// is left alone.
func (s *lineSplitter) split(pos int, indent bool) {
  if pos < s.start || pos >= s.end {
    return
  }
  end := pos
  for end < s.end && (s.src[end] == ' ' || s.src[end] == '\t') {
    end++
  }
  if end == s.end || shimscanner.SkipTrivia(s.src, end) != end {
    return
  }
  s.insert(pos, end, indent)
}

// splitBody moves a body without braces below its head when it does not fit
// behind it. An empty statement stays beside its keyword. The head reaches back
// to from, the place behind an `else` or the start of the statement.
func (s *lineSplitter) splitBody(body *shimast.Node, from int) {
  if body.Kind != shimast.KindBlock && body.Kind != shimast.KindEmptyStatement &&
    !spansLines(s.ctx.File, from, body.End()) && s.columns.at(body.End()) > s.width {
    s.split(body.Pos(), true)
  }
}

// splitMember breaks the line in front of a list member or a closing bracket. A
// block comment moves with the member behind it, and a line comment stays.
func (s *lineSplitter) splitMember(pos int, indent bool) {
  if pos < s.start || pos >= s.end || breaksAt(s.src, pos) {
    return
  }
  end := pos
  for end < s.end && (s.src[end] == ' ' || s.src[end] == '\t') {
    end++
  }
  if end < s.end && !strings.HasPrefix(s.src[end:], "//") {
    s.insert(pos, end, indent)
  }
}

// breaksAt reports whether a line ends at pos already, in front of it or behind
// blanks.
func breaksAt(src string, pos int) bool {
  if pos == 0 || src[pos-1] == '\n' || src[pos-1] == '\r' {
    return true
  }
  for src[pos] == ' ' || src[pos] == '\t' {
    pos++
  }
  return sourceLineBreakSize(src, pos) > 0
}

// insert replaces the blanks from pos to end by a line break.
func (s *lineSplitter) insert(pos, end int, indent bool) {
  if s.newline == "" {
    layout := loadFormatLayout(s.ctx)
    s.newline = layout.eol + layout.indent(s.indent()/layout.TabWidth)
    s.continuation = s.newline + layout.indent(1)
  }
  text := s.newline
  if indent {
    text = s.continuation
  }
  s.edits = append(s.edits, TextEdit{Pos: pos, End: end, Text: text})
}

// blanksBefore returns where the blanks in front of pos begin.
func blanksBefore(src string, pos int) int {
  for pos > 0 && (src[pos-1] == ' ' || src[pos-1] == '\t') {
    pos--
  }
  return pos
}

// splitClosingParen moves the `)` at pos to a line of its own.
func (s *lineSplitter) splitClosingParen(pos int) {
  s.splitMember(blanksBefore(s.src, pos), false)
}

// splitBrackets breaks a list at the places bracketBreaks found.
func (s *lineSplitter) splitBrackets(breaks []int) {
  for i, pos := range breaks {
    s.splitMember(pos, i+1 < len(breaks))
  }
}

// add takes the edit of a region, if there is one.
func (s *lineSplitter) add(edit *TextEdit) {
  if edit != nil {
    s.edits = append(s.edits, *edit)
  }
}

// report emits the breaks together. Inside a template or JSX a break would
// change text or layout, and a statement that moves is laid out in its new place.
func (s *lineSplitter) report(node *shimast.Node) {
  if len(s.edits) > 0 && !s.layouts.statementLineOf(node).moves && !hasJsxExpressionAncestor(node) && !hasTemplateSubstitutionAncestor(node) {
    s.ctx.ReportRangeFix(s.start, s.start, "Break long lines at token boundaries.", s.edits...)
  }
}

// bracketBreaks returns the places where Prettier breaks a pattern, a type or
// import attributes in brackets: one in front of each member, and one in front
// of the closing bracket. It returns nil for a node without members, and for one
// with a member over several lines that would move and leave its inner lines
// behind.
func (l *lineLayouts) bracketBreaks(node *shimast.Node) []int {
  src := l.ctx.File.Text()
  if node == nil || isJSDocGraft(node) {
    return nil
  }
  closing := blanksBefore(src, node.End()-1)
  var list *shimast.NodeList
  switch node.Kind {
  case shimast.KindObjectBindingPattern, shimast.KindArrayBindingPattern:
    list = node.AsBindingPattern().Elements
  case shimast.KindTypeLiteral:
    list = node.AsTypeLiteralNode().Members
  case shimast.KindTupleType:
    list = node.AsTupleTypeNode().Elements
  case shimast.KindImportAttributes:
    list = node.AsImportAttributes().Attributes
  case shimast.KindMappedType:
    return []int{shimscanner.SkipTrivia(src, node.Pos()) + 1, closing}
  }
  if list == nil || len(list.Nodes) == 0 {
    return nil
  }
  breaks := make([]int, 0, len(list.Nodes)+1)
  for _, member := range list.Nodes {
    l.steps++
    first := shimscanner.SkipTrivia(src, member.Pos())
    if !spansLines(l.ctx.File, member.Pos(), first) && spansLines(l.ctx.File, first, member.End()) {
      return nil
    }
    breaks = append(breaks, member.Pos())
  }
  return append(breaks, closing)
}

// opensOverLines reports whether an author broke behind the brace of a value or
// a type, which Prettier keeps.
func opensOverLines(src string, node *shimast.Node) bool {
  if node == nil || isJSDocGraft(node) {
    return false
  }
  open := shimscanner.SkipTrivia(src, node.Pos()) + 1
  switch node.Kind {
  case shimast.KindTypeLiteral, shimast.KindMappedType, shimast.KindObjectLiteralExpression:
    // A file that is being typed may end behind the brace.
    return open < len(src) && src[open] != '}' && sliceContainsNewline(src, open, shimscanner.SkipTrivia(src, open))
  }
  return false
}

// holdsForcedBreak reports whether Prettier prints a value over several lines at
// any width: it holds a statement body or an object that its author broke.
func (l *lineLayouts) holdsForcedBreak(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  l.steps++
  switch node.Kind {
  case shimast.KindObjectLiteralExpression:
    return opensOverLines(l.ctx.File.Text(), node) || node.ForEachChild(func(member *shimast.Node) bool {
      body := member.Body()
      return body != nil && isNonEmptyBlock(body) ||
        member.Kind == shimast.KindPropertyAssignment && l.holdsForcedBreak(member.Initializer())
    })
  case shimast.KindArrowFunction, shimast.KindFunctionExpression:
    body := node.Body()
    return body != nil && isNonEmptyBlock(body)
  case shimast.KindCallExpression, shimast.KindNewExpression, shimast.KindArrayLiteralExpression,
    shimast.KindParenthesizedExpression, shimast.KindAwaitExpression, shimast.KindNonNullExpression,
    shimast.KindAsExpression, shimast.KindSatisfiesExpression, shimast.KindPropertyAccessExpression,
    shimast.KindConditionalExpression, shimast.KindBinaryExpression:
    return node.ForEachChild(l.holdsForcedBreak)
  }
  return false
}

// firstBreakIn returns the end of the text that has to stay in front of the
// first place where an expression can break, or its end when it has none.
func firstBreakIn(src string, node *shimast.Node) int {
  start := shimscanner.SkipTrivia(src, node.Pos())
  inner := func(child *shimast.Node) int {
    if pos := firstBreakIn(src, child); pos < child.End() {
      return pos
    }
    return node.End()
  }
  arguments := func(callee *shimast.Node, list *shimast.NodeList) int {
    if pos := firstBreakIn(src, callee); pos < callee.End() {
      return pos
    }
    if list == nil || len(list.Nodes) == 0 || isRequireCall(node) || isModuleCall(node) {
      return node.End()
    }
    return list.Pos()
  }
  switch node.Kind {
  case shimast.KindObjectLiteralExpression, shimast.KindArrayLiteralExpression:
    if node.ForEachChild(func(*shimast.Node) bool { return true }) {
      return start + 1
    }
  case shimast.KindCallExpression:
    call := node.AsCallExpression()
    if breaksInCallee(node) {
      path := call.Expression
      for path.Expression().Kind == shimast.KindPropertyAccessExpression {
        path = path.Expression()
      }
      return path.Expression().End()
    }
    return arguments(call.Expression, call.Arguments)
  case shimast.KindNewExpression:
    call := node.AsNewExpression()
    return arguments(call.Expression, call.Arguments)
  case shimast.KindBinaryExpression:
    b := node.AsBinaryExpression()
    if pos := firstBreakIn(src, b.Left); pos < b.Left.End() {
      return pos
    }
    return b.OperatorToken.End()
  case shimast.KindConditionalExpression:
    test := node.AsConditionalExpression().Condition
    return min(firstBreakIn(src, test), test.End())
  case shimast.KindArrowFunction:
    if params := node.ParameterList(); params != nil && len(params.Nodes) > 0 && src[params.Pos()-1] == '(' {
      return params.Pos()
    }
    return node.AsArrowFunction().EqualsGreaterThanToken.End()
  case shimast.KindParenthesizedExpression, shimast.KindAwaitExpression, shimast.KindNonNullExpression,
    shimast.KindAsExpression, shimast.KindSatisfiesExpression, shimast.KindPropertyAccessExpression:
    return inner(node.Expression())
  }
  return node.End()
}

// isRequireCall reports a call of `require`, which stays beside its `=`.
func isRequireCall(node *shimast.Node) bool {
  return node.Kind == shimast.KindCallExpression && identifierText(node.Expression()) == "require"
}

// isPattern reports whether node destructures.
func isPattern(node *shimast.Node) bool {
  return node != nil && (node.Kind == shimast.KindObjectBindingPattern || node.Kind == shimast.KindArrayBindingPattern)
}

// patternForcesBreak reports whether Prettier breaks a pattern at any width: an
// object pattern does when a property holds a further pattern, unless it is the
// parameter of a function or has a default, and what encloses it follows.
func (l *lineLayouts) patternForcesBreak(pattern *shimast.Node) bool {
  if !isPattern(pattern) {
    return false
  }
  return answerOnce(l, l.forced, pattern, func() bool { return l.findForcedPattern(pattern) })
}

func (l *lineLayouts) findForcedPattern(pattern *shimast.Node) bool {
  owner := pattern.Parent
  forces := pattern.Kind == shimast.KindObjectBindingPattern
  switch owner.Kind {
  case shimast.KindParameter:
    forces = false
  case shimast.KindBindingElement:
    forces = forces && owner.Initializer() == nil
  case shimast.KindVariableDeclaration:
    forces = forces && owner.Parent.Kind != shimast.KindCatchClause
  }
  return slices.ContainsFunc(pattern.AsBindingPattern().Elements.Nodes, func(element *shimast.Node) bool {
    l.steps++
    name := element.Name()
    return isPattern(name) && (forces && element.Initializer() == nil || l.patternForcesBreak(name))
  })
}

// isComplexPattern reports the declarations whose pattern Prettier breaks before
// it looks for a break in the value: more than two properties, one of them with
// a default or another name.
func isComplexPattern(pattern *shimast.Node) bool {
  elements := pattern.AsBindingPattern().Elements.Nodes
  return pattern.Kind == shimast.KindObjectBindingPattern && len(elements) > 2 &&
    slices.ContainsFunc(elements, func(element *shimast.Node) bool {
      binding := element.AsBindingElement()
      return binding.DotDotDotToken == nil && (binding.PropertyName != nil || binding.Initializer != nil)
    })
}

// patternBreaks returns where a pattern breaks, or nil when it stays as it is.
// Below a node that the printer lays out as a whole a pattern stays, because
// that printer has no layout for a declaration over several lines.
func (l *lineLayouts) patternBreaks(pattern *shimast.Node) []int {
  return answerOnce(l, l.patterns, pattern, func() []int { return l.findPatternBreaks(pattern) })
}

func (l *lineLayouts) findPatternBreaks(pattern *shimast.Node) []int {
  src := l.ctx.File.Text()
  breaks := l.bracketBreaks(pattern)
  if breaks == nil || l.belowReflow(pattern) {
    return nil
  }
  start := shimscanner.SkipTrivia(src, pattern.Pos())
  line := l.line(pattern, start)
  end := 0
  switch owner := pattern.Parent; owner.Kind {
  case shimast.KindVariableDeclaration:
    end = declaredPatternEnd(line, owner)
  case shimast.KindBindingElement, shimast.KindParameter:
    // Whatever encloses the pattern breaks first.
    if !beginsLine(l.ctx.File, shimscanner.SkipTrivia(src, owner.Pos())) {
      return nil
    }
    end = l.memberPatternEnd(pattern, owner)
  }
  if end == 0 {
    return nil
  }
  if l.patternForcesBreak(pattern) {
    if slices.ContainsFunc(breaks, func(pos int) bool {
      return !sliceContainsNewline(src, pos, shimscanner.SkipTrivia(src, pos)) && !breaksAt(src, pos)
    }) {
      return breaks
    }
    return nil
  }
  if spansLines(l.ctx.File, start, pattern.End()) {
    return nil
  }
  if owner := pattern.Parent; owner.Kind == shimast.KindVariableDeclaration && isComplexPattern(pattern) &&
    l.holdsForcedBreak(owner.Initializer()) {
    return breaks
  }
  if !line.overflows(end) {
    return nil
  }
  return breaks
}

// declaredPatternEnd returns the end of the text that shares the line of a
// declared pattern, or zero for a declaration that is not laid out.
func declaredPatternEnd(line *lineSplitter, declaration *shimast.Node) int {
  src := line.src
  list := declaration.Parent
  if list.Kind == shimast.KindCatchClause {
    return blockHeadEnd(src, list.AsCatchClause().Block)
  }
  if list.Kind != shimast.KindVariableDeclarationList || len(list.AsVariableDeclarationList().Declarations.Nodes) != 1 {
    return 0
  }
  switch statement := list.Parent; statement.Kind {
  case shimast.KindForOfStatement, shimast.KindForInStatement:
    loop := statement.AsForInOrOfStatement()
    if end := firstBreakIn(src, loop.Expression); end < loop.Expression.End() {
      return end
    }
    if loop.Statement.Kind == shimast.KindBlock {
      return blockHeadEnd(src, loop.Statement)
    }
    return loop.Statement.Pos()
  case shimast.KindVariableStatement:
    value := declaration.Initializer()
    if value == nil {
      return 0
    }
    if isRequireCall(value) || isComplexPattern(declaration.Name()) {
      return line.layouts.textEnd(declaration, declaration.End())
    }
    behind := declaration.Name().End()
    if typ := declaration.Type(); typ != nil && !isJSDocGraft(typ) {
      behind = typ.End()
    }
    if equals := shimscanner.SkipTrivia(src, behind); src[equals] == '=' {
      return equals + 1
    }
  }
  return 0
}

// blockHeadEnd returns the end of what a block leaves on the line of its head:
// the brace, or both of an empty block. A block that is missing leaves nothing.
func blockHeadEnd(src string, block *shimast.Node) int {
  if block.Pos() == block.End() {
    return block.Pos()
  }
  open := shimscanner.SkipTrivia(src, block.Pos()) + 1
  if shimscanner.SkipTrivia(src, open) == block.End()-1 && !gapHasComment(src, open, block.End()) {
    return open + 1
  }
  return open
}

// memberPatternEnd is declaredPatternEnd for a pattern in a list that is broken
// already: up to the first break behind the pattern, or through its comma.
func (l *lineLayouts) memberPatternEnd(pattern, owner *shimast.Node) int {
  src := l.ctx.File.Text()
  if typ := owner.Type(); pattern.Kind == shimast.KindArrayBindingPattern {
    if breaks := l.bracketBreaks(typ); breaks != nil {
      return breaks[0]
    }
  }
  if value := owner.Initializer(); value != nil {
    if end := firstBreakIn(src, value); end < value.End() {
      return end
    }
  }
  if comma := findTokenAfter(src, owner.End(), ','); comma >= 0 {
    return comma + 1
  }
  return owner.End()
}

// waits reports whether something around node or in front of it breaks now. Node
// then moves to another column, so its own layout comes afterwards.
func (l *lineLayouts) waits(node *shimast.Node) bool {
  if parent := node.Parent; parent == nil || parent.Kind == shimast.KindBlock {
    return false
  }
  return answerOnce(l, l.waiting, node, func() bool { return l.breaksAround(node) || l.waits(node.Parent) })
}

// breaksAround reports whether the parent of node breaks now at a place that
// moves node.
func (l *lineLayouts) breaksAround(node *shimast.Node) bool {
  parent := node.Parent
  if l.region(parent) != nil {
    return true
  }
  var pattern *shimast.Node
  switch parent.Kind {
  case shimast.KindVariableDeclaration:
    pattern = parent.Name()
  case shimast.KindBindingElement:
    pattern = parent.Parent
  case shimast.KindParameter:
    if len(l.signature(parent.Parent).edits) > 0 {
      return true
    }
    pattern = parent.Name()
  case shimast.KindArrowFunction:
    return parent.Body() == node && len(l.signature(parent).edits) > 0
  case shimast.KindForOfStatement, shimast.KindForInStatement:
    loop := parent.AsForInOrOfStatement()
    if loop.Expression == node && loop.Initializer.Kind == shimast.KindVariableDeclarationList {
      // The parser accepts `for (const of a)` without a declaration.
      if declarations := loop.Initializer.AsVariableDeclarationList().Declarations.Nodes; len(declarations) > 0 {
        pattern = declarations[0].Name()
      }
    }
  }
  return isPattern(pattern) && l.patternBreaks(pattern) != nil
}

// signature returns the breaks of a function's signature.
func (l *lineLayouts) signature(node *shimast.Node) *lineSplitter {
  return answerOnce(l, l.signatures, node, func() *lineSplitter {
    line := l.line(node, shimscanner.SkipTrivia(l.ctx.File.Text(), node.Pos()))
    line.splitSignature(node)
    return line
  })
}

// enclosingSignature returns the nearest function whose signature holds node: in
// the type of a parameter, or in the type it returns.
func (l *lineLayouts) enclosingSignature(node *shimast.Node) *shimast.Node {
  parent := node.Parent
  if parent == nil || parent.Kind == shimast.KindBlock {
    return nil
  }
  return answerOnce(l, l.enclosing, node, func() *shimast.Node {
    if parent.Kind == shimast.KindParameter {
      return parent.Parent
    }
    if parent.FunctionLikeData() != nil && parent.Type() == node {
      return parent
    }
    return l.enclosingSignature(parent)
  })
}

// bracketPart is one bracketed part of a signature.
type bracketPart struct {
  node   *shimast.Node
  breaks []int
  // free marks a part that breaks as soon as the signature does. Another one
  // stays flat while the text up to through fits.
  free    bool
  through int
}

// splitParts breaks the parts of a signature from left to right. Behind a broken
// part the line begins anew with the closing bracket.
func (s *lineSplitter) splitParts(parts []bracketPart, shift int) {
  indent := s.indent()
  for _, part := range parts {
    if part.breaks == nil || !part.free && s.columns.at(part.through)+shift <= s.width {
      continue
    }
    s.splitBrackets(part.breaks)
    shift = indent + 1 - s.columns.at(part.node.End())
  }
}

// huggedParameter returns the parts in which the only parameter of a function
// breaks beside the parentheses, as Prettier's shouldHugTheOnlyFunctionParameter
// decides: a pattern, also with an empty or named default, or a name with an
// object type. The second result is false for every other list. behind is the end
// of the text that follows the parameter on its line.
func (l *lineLayouts) huggedParameter(list *shimast.NodeList, params []*shimast.Node, behind int) ([]bracketPart, bool) {
  if len(params) != 1 {
    return nil, false
  }
  src, param := l.ctx.File.Text(), params[0]
  name, typ, value := param.Name(), param.Type(), param.Initializer()
  if typ != nil && isJSDocGraft(typ) {
    typ = nil
  }
  if param.Modifiers() != nil || param.AsParameterDeclaration().DotDotDotToken != nil ||
    gapHasComment(src, list.Pos(), shimscanner.SkipTrivia(src, param.Pos())) || gapHasComment(src, param.End(), list.End()) {
    return nil, false
  }
  isObject := typ != nil && (typ.Kind == shimast.KindTypeLiteral || typ.Kind == shimast.KindMappedType)
  if !isPattern(name) {
    if !isObject || value != nil {
      return nil, false
    }
    return []bracketPart{{node: typ, breaks: l.bracketBreaks(typ), free: true}}, true
  }
  if value != nil && value.Kind != shimast.KindIdentifier &&
    ((value.Kind != shimast.KindObjectLiteralExpression && value.Kind != shimast.KindArrayLiteralExpression) ||
      firstBreakIn(src, value) != value.End()) {
    return nil, false
  }
  pattern := bracketPart{node: name, breaks: l.bracketBreaks(name), through: behind}
  if name.Kind == shimast.KindObjectBindingPattern {
    pattern.free = value == nil || l.patternForcesBreak(name)
  } else {
    pattern.free = l.patternForcesBreak(name)
  }
  parts := []bracketPart{pattern}
  if isObject || typ != nil && typ.Kind == shimast.KindTupleType {
    breaks := l.bracketBreaks(typ)
    if name.Kind == shimast.KindArrayBindingPattern && breaks != nil {
      parts[0].through = breaks[0]
    }
    parts = append(parts, bracketPart{node: typ, breaks: breaks, free: isObject && value == nil, through: behind})
  }
  return parts, true
}

// breaksBesideType reports whether the pattern of a hugged parameter breaks
// because its object type does. Prettier breaks both as soon as the signature is
// too long for one line, and it does not keep the lines an author gave that type.
func (s *lineSplitter) breaksBesideType(param *shimast.Node, behind int) bool {
  name, typ := param.Name(), param.Type()
  if name.Kind != shimast.KindObjectBindingPattern || param.Initializer() != nil ||
    typ == nil || isJSDocGraft(typ) || typ.Kind != shimast.KindTypeLiteral {
    return false
  }
  start := shimscanner.SkipTrivia(s.src, typ.Pos())
  if spansLines(s.ctx.File, s.start, start) || !spansLines(s.ctx.File, start, typ.End()) {
    return false
  }
  var nested func(*shimast.Node) bool
  nested = func(node *shimast.Node) bool {
    return opensOverLines(s.src, node) || node.ForEachChild(nested)
  }
  if typ.ForEachChild(nested) || gapHasComment(s.src, start, typ.End()) {
    return true
  }
  flat := strings.Join(strings.Fields(s.src[start:typ.End()]), " ")
  flat = strings.Replace(flat+"\n", "; }\n", " }", 1)
  return s.columns.at(start)+displayWidth(strings.TrimSuffix(flat, "\n"))+
    s.columns.at(behind)-s.columns.at(typ.End()) > s.width
}

// groupsOnlyParameter reports whether Prettier lets the object type that a
// function returns break before its only parameter does. An arrow function has no
// such rule.
func groupsOnlyParameter(node *shimast.Node, params []*shimast.Node) bool {
  typ := node.Type()
  if len(params) != 1 || node.Kind == shimast.KindArrowFunction || typ == nil ||
    typ.Kind != shimast.KindTypeLiteral && typ.Kind != shimast.KindMappedType {
    return false
  }
  generics := node.TypeParameters()
  if len(generics) != 1 {
    return len(generics) == 0
  }
  generic := generics[0].AsTypeParameterDeclaration()
  return generic.Constraint == nil && generic.DefaultType == nil
}

// splitSignature breaks the parameters of a function and the object type behind
// them. The body has its own layout, so a long one cannot break a short head.
func (s *lineSplitter) splitSignature(node *shimast.Node) {
  if node.FunctionLikeData() == nil || isTestCall(node.Parent) {
    return
  }
  list := node.ParameterList()
  if list == nil {
    return
  }
  // Decorators may stand on lines of their own above the signature.
  if modifiers := node.Modifiers(); modifiers != nil {
    for _, modifier := range modifiers.Nodes {
      if modifier.Kind == shimast.KindDecorator {
        s.start = shimscanner.SkipTrivia(s.src, modifier.End())
      }
    }
  }
  params := authoredNodes(list.Nodes)
  if len(params) == 0 || list.Pos() <= s.start || list.End() >= len(s.src) || s.src[list.Pos()-1] != '(' {
    return
  }
  closing := shimscanner.SkipTrivia(s.src, list.End())
  if closing >= len(s.src) || s.src[closing] != ')' {
    return
  }
  typ := node.Type()
  if typ != nil && isJSDocGraft(typ) {
    typ = nil
  }
  // end closes the text that stays on the line of the signature.
  end := closing + 1
  if typ != nil {
    end = typ.End()
  }
  if body := node.Body(); body != nil && body.Kind == shimast.KindBlock {
    end = blockHeadEnd(s.src, body)
  } else if node.Kind == shimast.KindArrowFunction && node.AsArrowFunction().EqualsGreaterThanToken != nil {
    end = node.AsArrowFunction().EqualsGreaterThanToken.End()
  } else if end < len(s.src) && s.src[end] == ';' {
    end++
  }
  // Below a node that the printer lays out as a whole nothing breaks unless the
  // line is too long.
  free := !s.layouts.belowReflow(node)
  returns := bracketPart{node: typ, through: end}
  returnsObject := typ != nil && (typ.Kind == shimast.KindTypeLiteral || typ.Kind == shimast.KindMappedType)
  returnsOverLines := opensOverLines(s.src, typ)
  // A parameter over several lines keeps its columns, so the list stays.
  overLines := spansLines(s.ctx.File, s.start, closing)
  if overLines && (!free || len(params) != 1 || !isPattern(params[0].Name())) {
    return
  }
  patterns := free && slices.ContainsFunc(params, func(param *shimast.Node) bool { return s.layouts.patternForcesBreak(param.Name()) })
  if !overLines && !patterns && !returnsOverLines && !s.overflows(end) {
    return
  }
  behind := end
  if returnsObject {
    returns.breaks = s.layouts.bracketBreaks(typ)
    if returnsOverLines || returns.breaks != nil {
      behind = shimscanner.SkipTrivia(s.src, typ.Pos()) + 1
    }
  }
  parts, hugged := s.layouts.huggedParameter(list, params, behind)
  if overLines {
    if hugged && s.breaksBesideType(params[0], behind) {
      s.splitBrackets(parts[0].breaks)
    }
    return
  }
  onlyReturns := groupsOnlyParameter(node, params) && !s.overflows(behind)
  forced := patterns || free && returnsOverLines && !onlyReturns
  if !forced && !s.overflows(end) && !s.overflows(behind) {
    return
  }
  // The type of a parameter and the returned type can contain signatures. Their
  // columns include what stands before them until the outer signature breaks.
  if outer := s.layouts.enclosingSignature(node); outer != nil &&
    shimscanner.SkipTrivia(s.src, outer.Pos()) >= lineStartOffset(s.ctx.File, s.start) {
    return
  }
  shift := 0
  if !forced && onlyReturns {
    parts = nil
  } else if !hugged {
    for _, param := range params {
      s.splitMember(param.Pos(), true)
    }
    s.splitClosingParen(closing)
    shift = s.indent() + 1 - s.columns.at(closing+1)
  }
  if !returnsOverLines {
    parts = append(parts, returns)
  }
  s.splitParts(parts, shift)
}

// attributesBrace returns the end of the `{` of import attributes that can
// break behind the named clause, or zero. Prettier keeps a lone `type` attribute
// on the line of its module.
func (l *lineLayouts) attributesBrace(clause *shimast.Node) int {
  var attributes *shimast.Node
  switch clause.Kind {
  case shimast.KindNamedExports:
    attributes = clause.Parent.AsExportDeclaration().Attributes
  case shimast.KindNamedImports:
    if isNamedImportWithAttributes(clause) {
      attributes = clause.Parent.Parent.AsImportDeclaration().Attributes
    }
  }
  if attributes == nil || isLoneTypeAttribute(attributes) {
    return 0
  }
  breaks := l.bracketBreaks(attributes)
  if breaks == nil || spansLines(l.ctx.File, clause.End(), breaks[0]) {
    return 0
  }
  return breaks[0]
}

// endsDeclaration reports whether attributes belong to an import or export
// declaration. An import type writes them as an object.
func endsDeclaration(attributes *shimast.Node) bool {
  return attributes.Parent.Kind == shimast.KindImportDeclaration || attributes.Parent.Kind == shimast.KindExportDeclaration
}

// isLoneTypeAttribute reports whether attributes are `{ type: "…" }` alone.
func isLoneTypeAttribute(attributes *shimast.Node) bool {
  list := attributes.AsImportAttributes().Attributes
  if list == nil || len(list.Nodes) != 1 {
    return false
  }
  attribute := list.Nodes[0]
  name := attribute.Name()
  return (name.Kind == shimast.KindIdentifier || name.Kind == shimast.KindStringLiteral) && name.Text() == "type" &&
    attribute.AsImportAttribute().Value.Kind == shimast.KindStringLiteral
}

// splitAttributes breaks import attributes once the names in front of them have
// their layout.
func (s *lineSplitter) splitAttributes(attributes *shimast.Node) {
  if !endsDeclaration(attributes) {
    return
  }
  breaks := s.layouts.bracketBreaks(attributes)
  if breaks == nil || isLoneTypeAttribute(attributes) || !s.overflows(s.layouts.textEnd(attributes, attributes.End())) {
    return
  }
  var clause *shimast.Node
  switch declaration := attributes.Parent; declaration.Kind {
  case shimast.KindImportDeclaration:
    if imported := declaration.AsImportDeclaration().ImportClause; imported != nil {
      clause = imported.AsImportClause().NamedBindings
    }
  case shimast.KindExportDeclaration:
    clause = declaration.AsExportDeclaration().ExportClause
  }
  if clause != nil && (clause.Kind == shimast.KindNamedImports || clause.Kind == shimast.KindNamedExports) &&
    !isSingleSpecifierNamedClause(clause) && s.overflows(breaks[0]) &&
    !spansLines(s.ctx.File, shimscanner.SkipTrivia(s.src, clause.Pos()), clause.End()) {
    return
  }
  s.splitBrackets(breaks)
}
