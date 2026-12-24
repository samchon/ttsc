package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// normalizeSyntaxGaps edits only horizontal trivia at parser boundaries.
// A child's full position follows its separator even when the separator
// has no AST node. Never scan through comments or line terminators.
func normalizeSyntaxGaps(ctx *Context, node *shimast.Node) {
  src := ctx.File.Text()
  var edits []TextEdit
  gap := func(from, to int, want string) {
    if from < 0 || to < from || to > len(src) {
      return
    }
    text := src[from:to]
    if text != want && strings.Trim(text, " \t") == "" {
      edits = append(edits, TextEdit{Pos: from, End: to, Text: want})
    }
  }
  before := func(child *shimast.Node, want string) {
    if child != nil && child.Pos() >= 0 && child.End() <= len(src) && child.Pos() < child.End() {
      gap(child.Pos(), shimscanner.SkipTrivia(src, child.Pos()), want)
    }
  }
  separator := func(child *shimast.Node, token byte) {
    if child == nil || child.Pos() <= node.Pos() || child.Pos() > len(src) || src[child.Pos()-1] != token {
      return
    }
    end := child.Pos() - 1
    start := end
    for start > node.Pos() && (src[start-1] == ' ' || src[start-1] == '\t') {
      start--
    }
    if start <= node.Pos() || src[start-1] == '\n' || src[start-1] == '\r' {
      return
    }
    if token == '=' {
      gap(start, end, " ")
    } else {
      gap(start, end, "")
    }
    before(child, " ")
  }
  switch node.Kind {
  case shimast.KindBinaryExpression:
    b := node.AsBinaryExpression()
    if b.OperatorToken == nil {
      return
    }
    if b.OperatorToken.Kind == shimast.KindCommaToken {
      before(b.OperatorToken, "")
    } else {
      before(b.OperatorToken, " ")
    }
    before(b.Right, " ")
  case shimast.KindConditionalExpression:
    c := node.AsConditionalExpression()
    before(c.QuestionToken, " ")
    before(c.WhenTrue, " ")
    before(c.ColonToken, " ")
    before(c.WhenFalse, " ")
  case shimast.KindForStatement, shimast.KindForOfStatement, shimast.KindForInStatement, shimast.KindIfStatement, shimast.KindWhileStatement:
    start := shimscanner.SkipTrivia(src, node.Pos())
    keyword := "for"
    body := singleControlFlowBody(node)
    switch node.Kind {
    case shimast.KindIfStatement:
      keyword = "if"
      body = node.AsIfStatement().ThenStatement
    case shimast.KindWhileStatement:
      keyword = "while"
    case shimast.KindForStatement:
      loop := node.AsForStatement()
      separator(loop.Condition, ';')
      separator(loop.Incrementor, ';')
    }
    end := start + len(keyword)
    if end < len(src) && src[start:end] == keyword {
      gap(end, shimscanner.SkipTrivia(src, end), " ")
    }
    if body != nil && body.Kind != shimast.KindEmptyStatement {
      before(body, " ")
    }
  case shimast.KindCallExpression, shimast.KindNewExpression:
    var args *shimast.NodeList
    if node.Kind == shimast.KindCallExpression {
      args = node.AsCallExpression().Arguments
    } else {
      args = node.AsNewExpression().Arguments
    }
    if args != nil && args.Pos() > node.Pos() && args.Pos() <= len(src) && src[args.Pos()-1] == '(' {
      end := args.Pos() - 1
      start := end
      for start > node.Pos() && (src[start-1] == ' ' || src[start-1] == '\t') {
        start--
      }
      if start > node.Pos() && src[start-1] != '\n' && src[start-1] != '\r' {
        gap(start, end, "")
      }
      for i, arg := range args.Nodes {
        if i > 0 {
          separator(arg, ',')
        }
      }
    }
  case shimast.KindTypeAliasDeclaration:
    separator(node.Type(), '=')
  case shimast.KindPropertyAssignment:
    separator(node.Initializer(), ':')
  case shimast.KindBindingElement, shimast.KindEnumMember:
    separator(node.Initializer(), '=')
  default:
    separator(node.Type(), ':')
    switch node.Kind {
    case shimast.KindVariableDeclaration, shimast.KindParameter, shimast.KindPropertyDeclaration, shimast.KindPropertySignature:
      if node.Kind == shimast.KindParameter && node.Pos() > 0 && node.Pos() <= len(src) && src[node.Pos()-1] == ',' {
        before(node, " ")
      }
      separator(node.Initializer(), '=')
    case shimast.KindArrowFunction:
      before(node.AsArrowFunction().EqualsGreaterThanToken, " ")
      before(node.Body(), " ")
    }
  }
  if len(edits) > 0 {
    ctx.ReportRangeFix(edits[0].Pos, edits[0].End, "Normalize token spacing.", edits...)
  }
}

// breakSyntaxLines inserts breaks only. A later pass can refine a child
// without rejoining its parent's line (#2124). Measure headers separately
// from their bodies so a long body cannot force a short header to split.
func breakSyntaxLines(ctx *Context, node *shimast.Node, start int, opts PrintOptions) {
  src := ctx.File.Text()
  line := lineStartOffset(ctx.File, start)
  columns := lineColumnsOf(ctx, opts.TabWidth)
  overflow := func(end int) bool {
    return end > start && end <= len(src) && lineStartOffset(ctx.File, end) == line &&
      columns.at(end) > opts.PrintWidth
  }
  var edits []TextEdit
  var newline, continuation string
  split := func(pos int, indent bool) {
    if pos < start || pos >= node.End() {
      return
    }
    end := pos
    for end < node.End() && (src[end] == ' ' || src[end] == '\t') {
      end++
    }
    if end == node.End() || shimscanner.SkipTrivia(src, end) != end {
      return
    }
    if newline == "" {
      layout := loadFormatLayout(ctx)
      depth := lineLeadingIndent(ctx.File, start, layout.tabWidth) / layout.tabWidth
      newline = layout.eol + layout.indent(depth)
      continuation = newline + layout.indent(1)
    }
    text := newline
    if indent {
      text = continuation
    }
    edits = append(edits, TextEdit{Pos: pos, End: end, Text: text})
  }
  switch node.Kind {
  case shimast.KindBinaryExpression:
    // Charge a condition for its closing parenthesis, never for its body.
    // Measure loop clauses and unbraced statements after their header splits.
    end := node.End()
    parent := node.Parent
    if parent != nil && parent.Kind == shimast.KindExpressionStatement {
      parent = parent.Parent
    }
    if parent != nil && shimscanner.SkipTrivia(src, parent.Pos()) >= line &&
      (parent.Kind == shimast.KindForStatement || parent.Kind == shimast.KindIfStatement || parent.Kind == shimast.KindWhileStatement) {
      if parent.Kind == shimast.KindForStatement || parent.Expression() != node {
        return
      }
      end = shimscanner.SkipTrivia(src, end) + 1
    } else {
      end = columns.textEnd(end)
    }
    if !overflow(end) || hasReflowAncestor(node) {
      return
    }
    root := node.AsBinaryExpression()
    if left := root.Left; left != nil && (left.Kind == shimast.KindArrayLiteralExpression || left.Kind == shimast.KindObjectLiteralExpression) && isDestructuringAssignmentTarget(left) {
      return
    }
    for current := node; current != nil && current.Kind == shimast.KindBinaryExpression; {
      b := current.AsBinaryExpression()
      if b.OperatorToken == nil || b.Right == nil {
        return
      }
      if b.OperatorToken.Kind != root.OperatorToken.Kind {
        break
      }
      split(b.OperatorToken.End(), true)
      current = b.Left
    }
  case shimast.KindIfStatement, shimast.KindWhileStatement, shimast.KindForStatement, shimast.KindForInStatement, shimast.KindForOfStatement:
    body := singleControlFlowBody(node)
    if node.Kind == shimast.KindIfStatement {
      branch := node.AsIfStatement()
      body = branch.ThenStatement
      if other := branch.ElseStatement; other != nil && other.Kind != shimast.KindBlock && other.Kind != shimast.KindIfStatement && overflow(other.End()) {
        split(other.Pos(), true)
      }
    }
    if body == nil || body.Pos() <= start || body.Pos() > len(src) || src[body.Pos()-1] != ')' {
      return
    }
    if body.Kind != shimast.KindBlock && body.Kind != shimast.KindEmptyStatement && overflow(body.End()) {
      split(body.Pos(), true)
    }
    if overflow(body.Pos()) {
      if node.Kind == shimast.KindForStatement {
        loop := node.AsForStatement()
        for _, clause := range []*shimast.Node{loop.Initializer, loop.Condition, loop.Incrementor} {
          if clause != nil {
            split(clause.Pos(), true)
          }
        }
      } else if node.Kind == shimast.KindForInStatement || node.Kind == shimast.KindForOfStatement {
        loop := node.AsForInOrOfStatement()
        if loop.Initializer != nil {
          split(loop.Initializer.Pos(), true)
        }
        if loop.Expression != nil {
          split(loop.Expression.Pos(), true)
        }
      } else if expr := node.Expression(); expr != nil {
        split(expr.Pos(), true)
      }
      close := body.Pos() - 1
      for close > start && (src[close-1] == ' ' || src[close-1] == '\t') {
        close--
      }
      split(close, false)
    }
  case shimast.KindFunctionDeclaration, shimast.KindFunctionExpression, shimast.KindArrowFunction,
    shimast.KindMethodDeclaration, shimast.KindMethodSignature, shimast.KindConstructor,
    shimast.KindCallSignature, shimast.KindConstructSignature, shimast.KindFunctionType, shimast.KindConstructorType:
    if isTestCall(node.Parent) {
      return
    }
    list := node.ParameterList()
    if list == nil {
      return
    }
    params := authoredNodes(list.Nodes)
    if len(params) == 0 || list.Pos() <= start || list.End() >= len(src) || src[list.Pos()-1] != '(' {
      return
    }
    close := shimscanner.SkipTrivia(src, list.End())
    if close >= len(src) || src[close] != ')' {
      return
    }
    end := close + 1
    if typ := node.Type(); typ != nil {
      end = typ.End()
    }
    if body := node.Body(); body != nil && body.Kind == shimast.KindBlock {
      end = shimscanner.SkipTrivia(src, body.Pos()) + 1
    } else if node.Kind == shimast.KindArrowFunction && node.AsArrowFunction().EqualsGreaterThanToken != nil {
      end = node.AsArrowFunction().EqualsGreaterThanToken.End()
    } else if end < len(src) && src[end] == ';' {
      end++
    }
    if !overflow(end) {
      return
    }
    // A parameter's type can itself contain signatures. Its original
    // column includes all preceding parameters until the outer list breaks.
    for parent := node.Parent; parent != nil && parent.Kind != shimast.KindBlock; parent = parent.Parent {
      if parent.Kind == shimast.KindParameter && parent.Parent != nil &&
        shimscanner.SkipTrivia(src, parent.Parent.Pos()) >= line {
        return
      }
    }
    for _, param := range params {
      split(param.Pos(), true)
    }
    split(list.End(), false)
  }
  if len(edits) > 0 && !hasJsxExpressionAncestor(node) && !hasTemplateSubstitutionAncestor(node) {
    ctx.ReportRangeFix(start, start, "Break long lines at token boundaries.", edits...)
  }
}
