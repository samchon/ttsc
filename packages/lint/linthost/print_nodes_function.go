package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// Function-shaped and statement-body node printers: arrow functions,
// function expressions, parenthesized expressions, block statements,
// and the two leaf statements a callback body is almost always made of
// — expression statements and return statements.
//
// These printers exist for one job: make callback-bearing code
// (`new Singleton(() => { … })`, `foo(x, function () { … })`) reflow
// with *consistent* indentation. The headline bug they fix is the
// verbatim-column hazard — an un-handled multi-line node keeps the
// source columns its lines were written at, so when the enclosing call
// re-indents, the callback header and its body drift apart.
//
// Coverage discipline. The signature (parameters, `=>` / `function`
// keyword, return type) is emitted verbatim because it almost never
// contains a newline and is not a reflow target. The *body* is where
// the newlines live, so the body is dispatched through PrintNode and
// re-indented by the Doc engine. Each printer ANDs the body's `covered`
// flag into its own result: a body the dispatcher cannot fully control
// taints the whole subtree and the formatPrintWidth rule abstains.
//
// The expression- and return-statement printers carry the same
// discipline one level deeper: a callback body whose statements are
// themselves calls (`outer(() => { inner(() => { … }); })`) only
// reflows when those statements dispatch to a real printer. Without
// them every multi-line statement would be verbatim and a nested
// callback would always abstain.

// printArrowFunction renders an arrow function. The portion before the
// body — parameters, optional return type, `=>` token — is emitted
// verbatim; only the body participates in reflow.
//
//  verbatim prefix      reflowed body
//  ┌──────────────┐     ┌──────────┐
//  (a, b): number =>    { return a; }
//
// A concise (expression) body is dispatched directly. A block body
// flows through printBlock, which re-indents its statements relative
// to the printer's current indent.
//
// The second return value is the `covered` flag: see PrintNode. The
// verbatim prefix is single-line in every realistic arrow, but a
// pathological multi-line parameter list would still taint coverage.
func printArrowFunction(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  arrow := node.AsArrowFunction()
  if arrow == nil || arrow.Body == nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  bare := ctx.arrowBody(arrow.Body)
  if arrowBodyBreaksAfterArrow(bare) || isPrintedCast(bare) || !ctx.inBody && isChain(bare) {
    // Prettier moves a cast and a chain behind `=>` too, but never hugs an arrow
    // for one.
    return printArrowWithBreakableExpressionBody(ctx, node, arrow.Body, bare)
  }
  return printFunctionLike(ctx, node, arrow.Body)
}

// arrowBody returns the body of an arrow function without the parentheses that a
// break behind the arrow replaces.
func (ctx *PrintContext) arrowBody(body *shimast.Node) *shimast.Node {
  if ctx.inBody {
    return body
  }
  return withoutParens(ctx.Source, body)
}

// arrowBodyBreaksAfterArrow reports the expression-body shapes for which
// Prettier can keep an arrow hugged to a call's opening line and break after
// `=>`. Object and array bodies already carry their own group and use the
// ordinary arrow printer; these shapes need a group owned by the arrow itself.
func arrowBodyBreaksAfterArrow(body *shimast.Node) bool {
  if body == nil {
    return false
  }
  switch body.Kind {
  case shimast.KindCallExpression,
    shimast.KindConditionalExpression,
    shimast.KindJsxElement,
    shimast.KindJsxSelfClosingElement,
    shimast.KindJsxFragment:
    return true
  }
  return false
}

// printArrowWithBreakableExpressionBody renders a concise arrow as one group
// with a Line immediately after `=>`. Flat mode emits the ordinary space;
// broken mode places the expression one indentation level below the arrow. bare is
// the body without the parentheses that a break replaces.
func printArrowWithBreakableExpressionBody(ctx *PrintContext, node, body, bare *shimast.Node) (Doc, bool) {
  nodeStart := shimscanner.SkipTrivia(ctx.Source, node.Pos())
  bodyStart := shimscanner.SkipTrivia(ctx.Source, body.Pos())
  if nodeStart < 0 || bodyStart < nodeStart || bodyStart > len(ctx.Source) {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  prefix := strings.TrimRight(ctx.Source[nodeStart:bodyStart], " \t\r\n")
  if hasLineBreak(prefix) || !strings.HasSuffix(prefix, "=>") {
    return printFunctionLike(ctx, node, body)
  }
  bodyDoc, covered := printBehindArrow(ctx, body, bare)
  return Group(Text(prefix), bodyDoc), covered
}

// printBehindArrow renders the body for the group of its arrow function. On one
// line Prettier keeps parentheses around a conditional.
func printBehindArrow(ctx *PrintContext, body, bare *shimast.Node) (Doc, bool) {
  doc, covered := PrintNode(ctx, bare)
  if bare != body && bare.Kind == shimast.KindConditionalExpression {
    doc = Concat(IfBreak(Doc{}, Text("(")), doc, IfBreak(Doc{}, Text(")")))
  }
  return Indent(ctx.indentUnit(), Line(), doc), covered
}

// printFunctionExpression renders a `function` expression. Like the
// arrow printer, the signature is verbatim and only the body reflows.
// Function expressions always carry a block body, so the body always
// flows through printBlock.
//
// The second return value is the `covered` flag: see PrintNode.
func printFunctionExpression(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  fn := node.AsFunctionExpression()
  if fn == nil || fn.Body == nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  return printFunctionLike(ctx, node, fn.Body)
}

// printFunctionLike is the shared body of the arrow / function-expression
// printers. It slices the verbatim signature from the node's first byte
// up to the body's first byte, dispatches the body, and concatenates
// the two.
//
// The signature slice intentionally includes the whitespace between the
// signature and the body (`=> ` keeps its trailing space, `) ` before a
// `function` body keeps its space) so the flat form reads naturally and
// the body's open brace lands where the user put it.
func printFunctionLike(ctx *PrintContext, node, body *shimast.Node) (Doc, bool) {
  nodeStart := shimscanner.SkipTrivia(ctx.Source, node.Pos())
  bodyStart := shimscanner.SkipTrivia(ctx.Source, body.Pos())
  if nodeStart < 0 || bodyStart < nodeStart || bodyStart > len(ctx.Source) {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  prefix := verbatimRange(ctx.Source, nodeStart, bodyStart)
  // A signature that itself spans multiple lines is a verbatim slice
  // with frozen interior columns — taint coverage so the rule abstains.
  prefixCovered := !hasLineBreak(ctx.Source[nodeStart:bodyStart])
  if ctx.drops(prefixCovered) {
    return prefix, false
  }
  bodyDoc, bodyCovered := PrintNode(ctx, body)
  return Concat(prefix, bodyDoc), prefixCovered && bodyCovered
}

// printObjectMember renders one member of an object literal by slicing its
// head verbatim and dispatching what follows.
//
// A member is the same shape as a function expression — a signature the printer
// keeps as written, then a body it lays out — so it goes through
// printFunctionLike. A shorthand method's body starts at its `{`, an accessor's
// likewise, and a property assignment's "body" is its initializer, which makes
// `m: () => { … }` reflow through the arrow printer instead of freezing.
//
// Without this every member printed verbatim, so an object literal held a
// single-line slice no enclosing reflow could break into: `{ m() { return 1; }
// }` had no hardline to honour however the layout was forced, which is why
// denying the print-width fast path for it changed nothing.
//
// The second return value is the `covered` flag: see PrintNode.
func printObjectMember(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  body := objectMemberBody(node)
  if body == nil {
    // A shorthand property (`{ a }`), a spread (`{ ...rest }`), or a member
    // whose body the parser did not produce. There is nothing to lay out, so
    // the source bytes round-trip.
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  // A comment between the head and the body would sit inside the verbatim
  // prefix and survive, but one after the body's close brace would not, so the
  // same guard the sibling printers use applies here.
  if listHasInterItemComments(ctx, node) {
    return verbatim(ctx, node), false
  }
  if doc, covered, ok := printAssignedMember(ctx, node); ok {
    return doc, covered
  }
  return printFunctionLike(ctx, node, body)
}

// objectMemberBody returns the part of an object-literal member the printer
// lays out — a callable member's block, or a property assignment's initializer
// — or nil when the member has neither.
func objectMemberBody(node *shimast.Node) *shimast.Node {
  switch node.Kind {
  case shimast.KindPropertyAssignment:
    if p := node.AsPropertyAssignment(); p != nil {
      return p.Initializer
    }
  case shimast.KindMethodDeclaration:
    if m := node.AsMethodDeclaration(); m != nil {
      return m.Body
    }
  case shimast.KindGetAccessor:
    if g := node.AsGetAccessorDeclaration(); g != nil {
      return g.Body
    }
  case shimast.KindSetAccessor:
    if s := node.AsSetAccessorDeclaration(); s != nil {
      return s.Body
    }
  }
  return nil
}

// printParenthesizedExpression renders `( expr )`. The parentheses are
// fixed punctuation; the inner expression is dispatched so a call or
// object literal wrapped in parens still reflows.
//
// The second return value is the `covered` flag: see PrintNode.
func printParenthesizedExpression(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  paren := node.AsParenthesizedExpression()
  if paren == nil || paren.Expression == nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  // A comment around the parens (`(/* c */ x)`, `(x /* c */)`) would be dropped
  // by the minted `(`/`)` — the parens are not AST children, so a nested
  // ParenthesizedExpression's gap comment slips past the top-level print-width
  // scan and is lost on reflow. Bail to verbatim and report UNCOVERED (hard
  // `false`, not `!nodeSpansMultipleLines`) so an enclosing reflow abstains
  // instead of breaking around this single-line verbatim paren, like the
  // object/array/call printers.
  if listHasInterItemComments(ctx, node) {
    return verbatim(ctx, node), false
  }
  if !ctx.inBody && losesParens(ctx.Source, node) {
    return PrintNode(ctx, paren.Expression)
  }
  inner, covered := PrintNode(ctx, paren.Expression)
  return Concat(Text("("), inner, Text(")")), covered
}

// isPrintedCast reports whether printCast lays node out. An assertion that the
// parser read from a JSDoc comment has no text of its own. Prettier breaks
// behind the `>` of `<T>x` unless an object or an array follows, so only those
// two are printed.
func isPrintedCast(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindAsExpression, shimast.KindSatisfiesExpression:
    return !isJSDocCast(node)
  case shimast.KindTypeAssertionExpression:
    switch node.Expression().Kind {
    case shimast.KindObjectLiteralExpression, shimast.KindArrayLiteralExpression:
      return true
    }
  }
  return false
}

// printCast renders `expr as T`, `expr satisfies T` and `<T>expr`. The type is
// copied and the expression is dispatched, so `{ … } as T` breaks inside its
// braces. The third return value is false for a cast that isPrintedCast leaves
// to the verbatim fallback, or one that holds a comment beside its parts.
//
// The second return value is the `covered` flag: see PrintNode.
func printCast(ctx *PrintContext, node *shimast.Node) (Doc, bool, bool) {
  if !isPrintedCast(node) || listHasInterItemComments(ctx, node) {
    return Doc{}, false, false
  }
  cast := node.Type()
  typeDoc, covered := verbatim(ctx, cast), !nodeSpansMultipleLines(ctx, cast)
  if ctx.drops(covered) {
    return typeDoc, false, true
  }
  inner, innerCovered := PrintNode(ctx, node.Expression())
  covered = covered && innerCovered
  switch node.Kind {
  case shimast.KindAsExpression:
    return Concat(inner, Text(" as "), typeDoc), covered, true
  case shimast.KindSatisfiesExpression:
    return Concat(inner, Text(" satisfies "), typeDoc), covered, true
  }
  return Concat(Text("<"), typeDoc, Text(">"), inner), covered, true
}

// printBlock renders a `{ … }` block statement. A statement-free block
// collapses to `{}`. A non-empty block always renders multi-line —
// matching every JavaScript formatter — with each statement on its own
// line, indented one unit from the block's base indent and the closing
// brace back at the base indent.
//
//  {
//    stmt;
//    stmt;
//  }
//
// Each statement is dispatched through PrintNode, so a statement that
// is itself reflowable (a long call) gets reflowed and a plain
// statement falls back to verbatim. Because the engine re-applies the
// indent at every Hardline, even a verbatim statement lands at the
// correct column — the verbatim-column hazard only bites *multi-line*
// verbatim nodes, and those taint `covered` so the rule abstains.
//
// The second return value is the `covered` flag: see PrintNode. A block
// is uncovered when any statement is uncovered, or when the block
// carries a comment that lives outside every statement's byte range —
// the freshly minted Hardline separators have no carrier slot for such
// trivia, so reflowing would silently drop the comment. The
// comment check guards the statement-free path too: `{ /* note */ }`
// has no statements but is *not* an empty block — collapsing it to `{}`
// would delete the comment, so the printer emits it verbatim instead.
func printBlock(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  block := node.AsBlock()
  if block == nil || block.Statements == nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  hasComment := blockHasNonStatementComment(ctx, node, block.Statements.Nodes)
  if len(block.Statements.Nodes) == 0 {
    if hasComment {
      // A one-line comment-only block is non-empty to Prettier: keep the
      // comment and give it the same hardline layout as a statement. A
      // multi-line comment body keeps its original columns and therefore
      // remains uncovered.
      start := shimscanner.SkipTrivia(ctx.Source, node.Pos())
      end := node.End()
      if start < 0 || end <= start+1 || end > len(ctx.Source) ||
        ctx.Source[start] != '{' || ctx.Source[end-1] != '}' {
        return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
      }
      rawInner := ctx.Source[start+1 : end-1]
      inner := strings.TrimSpace(rawInner)
      if inner == "" || hasLineBreak(rawInner) {
        return verbatim(ctx, node), false
      }
      return Concat(
        Text("{"),
        Indent(ctx.indentUnit(), Hardline(), Text(inner)),
        Hardline(),
        Text("}"),
      ), true
    }
    return Text("{}"), true
  }
  stmts := block.Statements.Nodes
  covered := !hasComment
  if ctx.drops(covered) {
    return Text("{"), false
  }
  outer := ctx.inBody
  ctx.inBody = true
  defer func() { ctx.inBody = outer }()
  items := make([]Doc, 0, len(stmts))
  for _, stmt := range stmts {
    if stmt == nil {
      return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
    }
    doc, childCovered := PrintNode(ctx, stmt)
    covered = covered && childCovered
    items = append(items, doc)
  }
  // Join statements with a Hardline, preserving a single user-authored
  // blank line between consecutive statements. The block printer mints
  // fresh separators, so a bare `Join(Hardline, …)` would silently
  // delete every blank line in the body on the first reflow. The blank
  // line is a Literalline — a bare newline with no indent — so the
  // empty line carries no trailing whitespace. Two or more blank lines
  // collapse to one, matching Prettier.
  bodyParts := make([]Doc, 0, len(items)*2)
  for i, item := range items {
    if i > 0 {
      // A lone leading-semicolon ASI guard stays glued to the statement
      // it protects (`;(expr)`): when the previous statement is an empty
      // `;` sitting directly against this one in the source, emit no line
      // break, so the reflow agrees with format/orphan-semi instead of
      // ping-ponging it back onto two lines every cascade pass.
      if stmts[i-1].Kind == shimast.KindEmptyStatement &&
        !rangeHasNewline(ctx.Source, stmts[i-1].End(), shimscanner.SkipTrivia(ctx.Source, stmts[i].Pos())) {
        bodyParts = append(bodyParts, item)
        continue
      }
      if blankLineBetweenStatements(ctx.Source, stmts[i-1].End(), stmts[i].Pos()) {
        bodyParts = append(bodyParts, Literalline())
      }
      bodyParts = append(bodyParts, Hardline())
    }
    bodyParts = append(bodyParts, item)
  }
  doc := Concat(
    Text("{"),
    Indent(ctx.indentUnit(), Hardline(), Concat(bodyParts...)),
    Hardline(),
    Text("}"),
  )
  return doc, covered
}

// rangeHasNewline reports whether src[start:end) contains a newline. Used
// to detect whether a leading-semicolon guard sits on the same line as
// the statement it protects.
func rangeHasNewline(src string, start, end int) bool {
  if start < 0 || end > len(src) || end <= start {
    return false
  }
  return hasLineBreak(src[start:end])
}

// blankLineBetweenStatements reports whether the source gap between the
// end of one block statement and the start of the next contains a blank
// line — two or more newlines. printBlock uses it to keep a single
// user-authored blank line between statements. blockHasNonStatementComment
// has already guaranteed the gap holds no comment when the block is
// covered, so the gap is pure whitespace and counting newlines suffices.
func blankLineBetweenStatements(src string, prevEnd, nextPos int) bool {
  nextStart := shimscanner.SkipTrivia(src, nextPos)
  if prevEnd < 0 || nextStart > len(src) || nextStart <= prevEnd {
    return false
  }
  newlines := 0
  for i := prevEnd; i < nextStart; {
    if size := sourceLineBreakSize(src, i); size > 0 {
      newlines++
      if newlines >= 2 {
        return true
      }
      i += size
    } else {
      i++
    }
  }
  return false
}

// nodeHasNonItemComment reports whether the node's byte range holds a `//` or
// `/*` outside every supplied item's token range. Block and switch printers
// join their items with minted Hardlines that have no slot for inter-item
// trivia, so a stray comment would be dropped by a reflow. Detecting it lets
// the printer report the node uncovered and the formatPrintWidth rule abstain.
//
// The scan mirrors rules_format_print_width.go::hasNonChildComments:
// comment-shaped bytes inside a complete statement token range (string
// literals, nested comments) are masked, so only genuine
// inter-statement comments surface.
func nodeHasNonItemComment(ctx *PrintContext, node *shimast.Node, items []*shimast.Node) bool {
  start := shimscanner.SkipTrivia(ctx.Source, node.Pos())
  end := node.End()
  if start < 0 || end < start || end > len(ctx.Source) {
    return false
  }
  gaps := commentGaps{src: ctx.Source, cursor: start}
  return slices.ContainsFunc(items, gaps.commentBefore) || gapHasComment(ctx.Source, gaps.cursor, end)
}

// blockHasNonStatementComment is the block-specific name retained for callers
// and focused tests; switch printers use the generalized item-range helper
// directly for clauses and statements.
func blockHasNonStatementComment(ctx *PrintContext, node *shimast.Node, stmts []*shimast.Node) bool {
  return nodeHasNonItemComment(ctx, node, stmts)
}

// printExpressionStatement renders an `expr;` statement. The expression
// is dispatched so a callback-body statement that is itself a call or
// object literal reflows; the trailing `;` is preserved when the source
// carries one.
//
// The dispatcher reaches this printer through the block printer, so
// nested callbacks (`outer(() => { inner(() => { … }); })`) reflow at
// every depth instead of stalling on the verbatim fallback.
//
// The second return value is the `covered` flag: see PrintNode. The
// printer falls back to verbatim for a comment between the expression and
// its `;`, which has no carrier slot and would be dropped.
func printExpressionStatement(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  stmt := node.AsExpressionStatement()
  if stmt == nil || stmt.Expression == nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  if gapHasComment(ctx.Source, stmt.Expression.End(), node.End()) {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  exprDoc, covered := PrintNode(ctx, stmt.Expression)
  parts := []Doc{exprDoc}
  if sourceHasStatementTerminator(ctx.Source, node.End()) {
    parts = append(parts, Text(";"))
  }
  return Concat(parts...), covered
}

// printReturnStatement renders a `return expr;` statement. Like the
// expression-statement printer, the returned expression is dispatched
// so a returned callback or object literal reflows.
//
// A bare `return;` carries no expression and is emitted verbatim — it
// is a single token with nothing to reflow.
//
// The second return value is the `covered` flag: see PrintNode. The
// printer falls back to verbatim for a comment between the expression and
// its `;`.
func printReturnStatement(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  stmt := node.AsReturnStatement()
  if stmt == nil || stmt.Expression == nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  if gapHasComment(ctx.Source, stmt.Expression.End(), node.End()) {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  // A comment between `return` and its argument (`return /* c */ x`) lives in
  // the argument's leading trivia and would be dropped by the minted
  // `Text("return ")` — the gap is not an AST child, and a return statement is
  // only reached as a nested child of a block, so the outer print-width and
  // block scans mask it. Bail to verbatim (uncovered) like the round-7 printers.
  if gapHasComment(ctx.Source, stmt.Expression.Pos(), shimscanner.SkipTrivia(ctx.Source, stmt.Expression.Pos())) {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  exprDoc, covered := PrintNode(ctx, stmt.Expression)
  parts := []Doc{Text("return "), exprDoc}
  if sourceHasStatementTerminator(ctx.Source, node.End()) {
    parts = append(parts, Text(";"))
  }
  return Concat(parts...), covered
}
