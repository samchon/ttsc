package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// printControlFlowStatement renders a loop, `if`, `try`, or `switch` by
// preserving its headers and clause keywords exactly as written while laying
// out the blocks and statements they control.
//
// The preserved gaps keep `format/clause-join` as the owner of header spacing
// and retain comments without minting new `else`, `catch`, or `finally`
// tokens. A multi-line preserved gap taints coverage because its original
// interior columns cannot be re-indented safely.
//
// A BRACELESS body is left alone entirely. Prettier indents it one level past
// the header, which is layout the block-depth model has no frame for, and
// `format/indent` cedes it for exactly that reason (`cededUnderBracelessBody`).
//
// The second return value is the `covered` flag: see PrintNode.
func printControlFlowStatement(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  switch node.Kind {
  case shimast.KindForStatement,
    shimast.KindForOfStatement,
    shimast.KindForInStatement,
    shimast.KindWhileStatement:
    body, _ := controlledBodies(node)
    if body.Kind != shimast.KindBlock {
      return verbatimNode(ctx, node)
    }
    return printNodeAroundChildren(ctx, node, []*shimast.Node{body})
  case shimast.KindIfStatement:
    children, ok := printableIfChildren(node)
    if !ok {
      return verbatimNode(ctx, node)
    }
    return printNodeAroundChildren(ctx, node, children)
  case shimast.KindTryStatement:
    return printNodeAroundChildren(ctx, node, tryBlocks(node.AsTryStatement()))
  default: // a `switch`
    return printNodeAroundChildren(ctx, node, []*shimast.Node{node.AsSwitchStatement().CaseBlock})
  }
}

// controlledBodies returns the statement that node controls, and the one behind
// its `else`. Either is nil when node has none. A label is left out, because
// Prettier neither moves nor indents what stands behind it.
func controlledBodies(node *shimast.Node) (body, other *shimast.Node) {
  switch node.Kind {
  case shimast.KindIfStatement:
    branch := node.AsIfStatement()
    return branch.ThenStatement, branch.ElseStatement
  case shimast.KindForStatement:
    return node.AsForStatement().Statement, nil
  case shimast.KindForOfStatement, shimast.KindForInStatement:
    return node.AsForInOrOfStatement().Statement, nil
  case shimast.KindWhileStatement:
    return node.AsWhileStatement().Statement, nil
  case shimast.KindDoStatement:
    return node.AsDoStatement().Statement, nil
  case shimast.KindWithStatement:
    return node.AsWithStatement().Statement, nil
  }
  return nil, nil
}

// printableIfChildren returns the branches an if-printer may lay out. Every
// concrete branch must be a block; an `else if` is accepted recursively because
// its own printer applies the same invariant. A braceless branch makes the
// whole statement fall back to verbatim rather than formatting only one half.
func printableIfChildren(node *shimast.Node) ([]*shimast.Node, bool) {
  stmt := node.AsIfStatement()
  if stmt.ThenStatement.Kind != shimast.KindBlock {
    return nil, false
  }
  children := []*shimast.Node{stmt.ThenStatement}
  if stmt.ElseStatement == nil {
    return children, true
  }
  if stmt.ElseStatement.Kind == shimast.KindBlock {
    return append(children, stmt.ElseStatement), true
  }
  if stmt.ElseStatement.Kind == shimast.KindIfStatement {
    if _, ok := printableIfChildren(stmt.ElseStatement); ok {
      return append(children, stmt.ElseStatement), true
    }
  }
  return nil, false
}

// tryBlocks returns the try, catch, and finally blocks in source order. The catch
// declaration stays in the preserved gap before its block.
func tryBlocks(stmt *shimast.TryStatement) []*shimast.Node {
  blocks := []*shimast.Node{stmt.TryBlock}
  if stmt.CatchClause != nil {
    blocks = append(blocks, stmt.CatchClause.AsCatchClause().Block)
  }
  if stmt.FinallyBlock != nil {
    blocks = append(blocks, stmt.FinallyBlock)
  }
  return blocks
}

// printNodeAroundChildren preserves the source gaps around selected children
// and dispatches those children through the structured printer. The selected
// ranges must be non-overlapping and in source order.
func printNodeAroundChildren(ctx *PrintContext, node *shimast.Node, children []*shimast.Node) (Doc, bool) {
  start := shimscanner.SkipTrivia(ctx.Source, node.Pos())
  end := node.End()
  cursor := start
  covered := true
  parts := make([]Doc, 0, len(children)*2+1)
  for _, child := range children {
    childStart := shimscanner.SkipTrivia(ctx.Source, child.Pos())
    childEnd := child.End()
    if childEnd < childStart {
      // The parser puts a missing child in front of the trivia it stands behind.
      return verbatimNode(ctx, node)
    }
    gap := ctx.Source[cursor:childStart]
    covered = covered && !hasLineBreak(gap)
    if ctx.drops(covered) {
      return Text(gap), false
    }
    parts = append(parts, Text(gap))
    childDoc, childCovered := PrintNode(ctx, child)
    covered = covered && childCovered
    parts = append(parts, childDoc)
    cursor = childEnd
  }
  suffix := ctx.Source[cursor:end]
  covered = covered && !hasLineBreak(suffix)
  parts = append(parts, Text(suffix))
  return Concat(parts...), covered
}

// printSwitchCaseBlock renders the braces and clauses of a switch. Clauses are
// indented once beneath the switch; their statements are indented once more.
func printSwitchCaseBlock(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  start := shimscanner.SkipTrivia(ctx.Source, node.Pos())
  end := node.End()
  if end <= start || ctx.Source[start] != '{' || ctx.Source[end-1] != '}' {
    return verbatimNode(ctx, node)
  }
  clauses := node.AsCaseBlock().Clauses.Nodes
  if nodeHasNonItemComment(ctx, node, clauses) {
    return verbatim(ctx, node), false
  }
  if len(clauses) == 0 {
    // Prettier parts the braces of a `switch` also without a clause.
    return Concat(Text("{"), Hardline(), Text("}")), true
  }
  docs := make([]Doc, 0, len(clauses))
  covered := true
  for _, clause := range clauses {
    doc, childCovered := printSwitchClause(ctx, clause)
    covered = covered && childCovered
    docs = append(docs, doc)
  }
  body := joinPrintedNodes(ctx, clauses, docs)
  return Concat(
    Text("{"),
    Indent(ctx.indentUnit(), Hardline(), body),
    Hardline(),
    Text("}"),
  ), covered
}

// printSwitchClause renders `case` or `default` plus its statement list. A block
// that is the only statement stands behind the label (see loneBlock); any other
// statement begins on the next indented line.
func printSwitchClause(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  statements := node.CaseOrDefaultClauseData().Statements.Nodes
  if nodeHasNonItemComment(ctx, node, statements) {
    return verbatim(ctx, node), false
  }
  start := shimscanner.SkipTrivia(ctx.Source, node.Pos())
  if len(statements) == 0 {
    source := strings.TrimRight(ctx.Source[start:node.End()], " \t\r\n")
    return Text(source), !hasLineBreak(source)
  }
  header := strings.TrimRight(ctx.Source[start:shimscanner.SkipTrivia(ctx.Source, statements[0].Pos())], " \t\r\n")
  covered := !hasLineBreak(header)
  docs := make([]Doc, 0, len(statements))
  for _, statement := range statements {
    doc, childCovered := PrintNode(ctx, statement)
    covered = covered && childCovered
    docs = append(docs, doc)
  }
  if loneBlock(statements) == statements[0] {
    parts := []Doc{Text(header), Text(" "), docs[0]}
    if len(statements) > 1 {
      rest := joinPrintedNodes(ctx, statements[1:], docs[1:])
      parts = append(parts, Indent(ctx.indentUnit(), Hardline(), rest))
    }
    return Concat(parts...), covered
  }
  return Concat(
    Text(header),
    Indent(ctx.indentUnit(), Hardline(), joinPrintedNodes(ctx, statements, docs)),
  ), covered
}

// loneBlock returns the block among the statements of a clause when all others
// are empty, and nil otherwise. Prettier writes `case X: {` for such a block and
// gives any other one a line of its own below the label.
func loneBlock(statements []*shimast.Node) *shimast.Node {
  var block *shimast.Node
  for _, statement := range statements {
    if statement.Kind == shimast.KindEmptyStatement {
      continue
    }
    if block != nil || statement.Kind != shimast.KindBlock {
      return nil
    }
    block = statement
  }
  return block
}

// printVariableStatement dispatches every initializer while preserving names,
// type annotations, commas, modifiers, and the terminator verbatim. Several
// declarators with a value get a line each, unless a comment stands between two.
func printVariableStatement(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if declarators := severalDeclarators(node); assignsDeclarator(declarators) && !statementsHaveCommentBetween(ctx.Source, declarators) {
    return printDeclarators(ctx, node, declarators)
  }
  declarations := node.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes
  values := make([]*shimast.Node, 0, len(declarations))
  for _, declaration := range declarations {
    if value := declaration.Initializer(); value != nil {
      values = append(values, value)
    }
  }
  return printNodeAroundChildren(ctx, node, values)
}

// printDeclarators gives every declarator behind the first one a line, and
// indents them all by one level.
func printDeclarators(ctx *PrintContext, node *shimast.Node, declarators []*shimast.Node) (Doc, bool) {
  first, last := declarators[0], declarators[len(declarators)-1]
  head := ctx.Source[shimscanner.SkipTrivia(ctx.Source, node.Pos()):shimscanner.SkipTrivia(ctx.Source, first.Pos())]
  suffix := ctx.Source[last.End():node.End()]
  covered := !hasLineBreak(head) && !hasLineBreak(suffix)
  parts := []Doc{Text(head)}
  for i, declarator := range declarators {
    var values []*shimast.Node
    if value := declarator.Initializer(); value != nil {
      values = append(values, value)
    }
    doc, childCovered := printNodeAroundChildren(ctx, declarator, values)
    covered = covered && childCovered
    if ctx.drops(covered) {
      return doc, false
    }
    if i > 0 {
      parts = append(parts, Text(","), Indent(ctx.indentUnit(), Hardline(), doc))
    } else {
      parts = append(parts, Indent(ctx.indentUnit(), doc))
    }
  }
  return Concat(append(parts, Text(suffix))...), covered
}

// printThrowStatement preserves `throw` and its terminator while dispatching
// the thrown expression so a nested callback or literal can reflow.
func printThrowStatement(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  return printNodeAroundChildren(ctx, node, []*shimast.Node{node.AsThrowStatement().Expression})
}

// joinPrintedNodes joins source-ordered nodes with hard lines while retaining
// one author-written blank line. An empty-statement ASI guard remains glued to
// the statement it protects, mirroring printBlock's established behavior.
func joinPrintedNodes(ctx *PrintContext, nodes []*shimast.Node, docs []Doc) Doc {
  parts := make([]Doc, 0, len(docs)*2)
  for i, doc := range docs {
    if i > 0 {
      if nodes[i-1].Kind == shimast.KindEmptyStatement &&
        !rangeHasNewline(ctx.Source, nodes[i-1].End(), shimscanner.SkipTrivia(ctx.Source, nodes[i].Pos())) {
        parts = append(parts, doc)
        continue
      }
      if blankLineBetweenStatements(ctx.Source, nodes[i-1].End(), nodes[i].Pos()) {
        parts = append(parts, Literalline())
      }
      parts = append(parts, Hardline())
    }
    parts = append(parts, doc)
  }
  return Concat(parts...)
}
