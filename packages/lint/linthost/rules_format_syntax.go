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
  line := newLineSplitter(ctx, start, node.End(), opts)
  switch node.Kind {
  case shimast.KindObjectBindingPattern, shimast.KindArrayBindingPattern:
    line.splitBrackets(patternBreaks(ctx, node, opts))
  case shimast.KindImportAttributes:
    line.splitAttributes(node)
  case shimast.KindBinaryExpression:
    // Charge a condition for its closing parenthesis, never for its body.
    // Measure loop clauses and unbraced statements after their header splits.
    end := node.End()
    parent := node.Parent
    if parent != nil && parent.Kind == shimast.KindExpressionStatement {
      parent = parent.Parent
    }
    if parent != nil && shimscanner.SkipTrivia(src, parent.Pos()) >= lineStartOffset(ctx.File, start) &&
      (parent.Kind == shimast.KindForStatement || parent.Kind == shimast.KindIfStatement || parent.Kind == shimast.KindWhileStatement) {
      if parent.Kind == shimast.KindForStatement || parent.Expression() != node {
        return
      }
      end = shimscanner.SkipTrivia(src, end) + 1
    } else {
      end = line.columns.textEnd(end)
    }
    if !line.overflows(end) || hasReflowAncestor(node) || waitsForBrackets(ctx, node, opts) {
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
      line.split(b.OperatorToken.End(), true)
      current = b.Left
    }
  case shimast.KindIfStatement, shimast.KindWhileStatement, shimast.KindForStatement, shimast.KindForInStatement, shimast.KindForOfStatement:
    body := singleControlFlowBody(node)
    if node.Kind == shimast.KindIfStatement {
      branch := node.AsIfStatement()
      body = branch.ThenStatement
      if other := branch.ElseStatement; other != nil && other.Kind != shimast.KindBlock && other.Kind != shimast.KindIfStatement && line.overflows(other.End()) {
        line.split(other.Pos(), true)
      }
    }
    if body == nil || body.Pos() <= start || body.Pos() > len(src) || src[body.Pos()-1] != ')' {
      return
    }
    if body.Kind != shimast.KindBlock && body.Kind != shimast.KindEmptyStatement && line.overflows(body.End()) {
      line.split(body.Pos(), true)
    }
    if line.overflows(body.Pos()) {
      switch node.Kind {
      case shimast.KindForInStatement, shimast.KindForOfStatement:
        // Prettier keeps this head on one line. The pattern in front of the
        // keyword and the value behind it break by themselves.
      case shimast.KindForStatement:
        loop := node.AsForStatement()
        for _, clause := range []*shimast.Node{loop.Initializer, loop.Condition, loop.Incrementor} {
          if clause != nil {
            line.split(clause.Pos(), true)
          }
        }
        line.splitClosingParen(body.Pos() - 1)
      default:
        line.split(node.Expression().Pos(), true)
        line.splitClosingParen(body.Pos() - 1)
      }
    }
  case shimast.KindFunctionDeclaration, shimast.KindFunctionExpression, shimast.KindArrowFunction,
    shimast.KindMethodDeclaration, shimast.KindMethodSignature, shimast.KindConstructor,
    shimast.KindCallSignature, shimast.KindConstructSignature, shimast.KindFunctionType, shimast.KindConstructorType:
    line.splitSignature(node)
    if len(line.edits) > 0 && waitsForBrackets(ctx, node, opts) {
      return
    }
  }
  line.report(node)
}
