package linthost

import (
  "math"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// A chain is a run of operators such as `a && b && c` or `a + b * c`. This file
// ports the layout Prettier gives it (print/binaryish.js): operators of one
// precedence break together, each at the end of its line. Assignments and commas
// are no chains.

// operatorPrecedence orders the operators of chains, and is zero for any other
// token.
func operatorPrecedence(kind shimast.Kind) int {
  switch kind {
  case shimast.KindQuestionQuestionToken:
    return 1
  case shimast.KindBarBarToken:
    return 2
  case shimast.KindAmpersandAmpersandToken:
    return 3
  case shimast.KindBarToken:
    return 4
  case shimast.KindCaretToken:
    return 5
  case shimast.KindAmpersandToken:
    return 6
  case shimast.KindEqualsEqualsToken, shimast.KindExclamationEqualsToken,
    shimast.KindEqualsEqualsEqualsToken, shimast.KindExclamationEqualsEqualsToken:
    return equalityPrecedence
  case shimast.KindLessThanToken, shimast.KindLessThanEqualsToken, shimast.KindGreaterThanToken,
    shimast.KindGreaterThanEqualsToken, shimast.KindInKeyword, shimast.KindInstanceOfKeyword:
    return 8
  case shimast.KindLessThanLessThanToken, shimast.KindGreaterThanGreaterThanToken,
    shimast.KindGreaterThanGreaterThanGreaterThanToken:
    return shiftPrecedence
  case shimast.KindPlusToken, shimast.KindMinusToken:
    return 10
  case shimast.KindAsteriskToken, shimast.KindSlashToken, shimast.KindPercentToken:
    return multiplicativePrecedence
  case shimast.KindAsteriskAsteriskToken:
    return powerPrecedence
  }
  return 0
}

const (
  lastLogicalPrecedence    = 3
  equalityPrecedence       = 7
  shiftPrecedence          = 9
  multiplicativePrecedence = 11
  powerPrecedence          = 12
)

// chainPrecedence returns the precedence of a chain's last operator, or zero for
// a node that is no chain.
func chainPrecedence(node *shimast.Node) int {
  if node == nil || node.Kind != shimast.KindBinaryExpression {
    return 0
  }
  return operatorPrecedence(node.AsBinaryExpression().OperatorToken.Kind)
}

func isChain(node *shimast.Node) bool { return chainPrecedence(node) > 0 }

// isLogicalChain reports `&&`, `||` and `??`, which Prettier's tree tells from the
// other operators.
func isLogicalChain(node *shimast.Node) bool {
  precedence := chainPrecedence(node)
  return precedence > 0 && precedence <= lastLogicalPrecedence
}

// flattensLeft reports whether the left side of a chain breaks together with
// it, as Prettier's shouldFlatten decides. A reader could mistake how the other
// pairs are grouped, so those stay together.
func flattensLeft(node *shimast.Node) bool {
  chain := node.AsBinaryExpression()
  precedence := chainPrecedence(node)
  if chainPrecedence(chain.Left) != precedence {
    return false
  }
  switch precedence {
  case equalityPrecedence, shiftPrecedence, powerPrecedence:
    return false
  case multiplicativePrecedence:
    operator := chain.OperatorToken.Kind
    return operator != shimast.KindPercentToken && operator == chain.Left.AsBinaryExpression().OperatorToken.Kind
  }
  return true
}

// keepsRightSide reports whether the right side stays beside its operator,
// because it breaks inside brackets of its own (shouldInlineLogicalExpression).
func keepsRightSide(node *shimast.Node) bool {
  if !isLogicalChain(node) {
    return false
  }
  switch right := node.AsBinaryExpression().Right; right.Kind {
  case shimast.KindObjectLiteralExpression:
    return len(right.Properties()) > 0
  case shimast.KindArrayLiteralExpression:
    return len(right.Elements()) > 0
  }
  return false
}

// angleBrackets knows which operators `>`, `>>` and `>>>` have a `<` in front.
// TypeScript reads `p << q >>` at the end of a line as `p` with type arguments, so
// such an operator keeps what is behind it on its line. Prettier never writes this
// case, because it puts parentheses around `p << q`.
type angleBrackets struct {
  first  map[*shimast.Node]int
  opened map[*shimast.Node]bool
}

// closes reports whether a line break behind the operator of chain could end type
// arguments. It does not ask whether the text between is a type.
func (a *angleBrackets) closes(chain *shimast.Node) bool {
  operator := chain.AsBinaryExpression().OperatorToken
  switch operator.Kind {
  case shimast.KindGreaterThanToken, shimast.KindGreaterThanGreaterThanToken, shimast.KindGreaterThanGreaterThanGreaterThanToken:
    return a.firstIn(chain) < operator.Pos() || a.openedBefore(chain)
  }
  return false
}

// openedBefore reports a `<` in front of node in what encloses it, up to the
// statement.
func (a *angleBrackets) openedBefore(node *shimast.Node) bool {
  parent := node.Parent
  if parent == nil || parent.Kind >= shimast.KindFirstStatement && parent.Kind <= shimast.KindLastStatement {
    return false
  }
  if opened, ok := a.opened[node]; ok {
    return opened
  }
  opened := a.firstIn(parent) < node.Pos() || a.openedBefore(parent)
  if a.opened == nil {
    a.opened = map[*shimast.Node]bool{}
  }
  a.opened[node] = opened
  return opened
}

// firstIn returns the position of the first operator `<` or `<<` of node that
// stands in no bracket inside it, or math.MaxInt.
func (a *angleBrackets) firstIn(node *shimast.Node) int {
  if first, ok := a.first[node]; ok {
    return first
  }
  first := math.MaxInt
  node.ForEachChild(func(child *shimast.Node) bool {
    switch child.Kind {
    case shimast.KindLessThanToken, shimast.KindLessThanLessThanToken:
      first = min(first, child.Pos())
    case shimast.KindBinaryExpression, shimast.KindConditionalExpression, shimast.KindArrowFunction,
      shimast.KindAsExpression, shimast.KindSatisfiesExpression, shimast.KindYieldExpression:
      first = min(first, a.firstIn(child))
    }
    return false
  })
  if a.first == nil {
    a.first = map[*shimast.Node]int{}
  }
  a.first[node] = first
  return first
}

// isJsx reports an element or a fragment.
func isJsx(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindJsxElement, shimast.KindJsxSelfClosingElement, shimast.KindJsxFragment:
    return true
  }
  return false
}

// withParens returns node with the parentheses around it, and syntaxParent what
// holds both. Prettier's tree has no node for parentheses.
func withParens(node *shimast.Node) *shimast.Node {
  for node.Parent != nil && node.Parent.Kind == shimast.KindParenthesizedExpression {
    node = node.Parent
  }
  return node
}

func syntaxParent(node *shimast.Node) *shimast.Node { return withParens(node).Parent }

// withoutParens returns the chain or conditional that node holds in parentheses,
// where Prettier writes none, and node itself in any other case. A comment, a
// leading brace and an `in` that begins a loop keep the parentheses.
func withoutParens(src string, node *shimast.Node) *shimast.Node {
  inner := stripParens(node)
  if inner == node || !isChain(inner) && inner.Kind != shimast.KindConditionalExpression {
    return node
  }
  start := shimscanner.SkipTrivia(src, inner.Pos())
  if src[start] == '{' || holdsIn(inner) && beginsLoop(node) || gapHasComment(src, node.Pos(), start) || gapHasComment(src, inner.End(), node.End()) {
    return node
  }
  return inner
}

// holdsIn reports whether an operator `in` stands outside of any bracket.
func holdsIn(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    return binary.OperatorToken.Kind == shimast.KindInKeyword || holdsIn(binary.Left) || holdsIn(binary.Right)
  case shimast.KindConditionalExpression:
    return node.ForEachChild(holdsIn)
  case shimast.KindArrowFunction:
    return holdsIn(node.Body())
  case shimast.KindYieldExpression:
    return node.Expression() != nil && holdsIn(node.Expression())
  case shimast.KindAsExpression, shimast.KindSatisfiesExpression:
    return holdsIn(node.Expression())
  }
  return false
}

// beginsLoop reports whether node stands in front of the first `;` of a `for`
// head. A bare `in` would make it the head of another loop there.
func beginsLoop(node *shimast.Node) bool {
  for parent := node.Parent; parent != nil; node, parent = parent, parent.Parent {
    if parent.Kind == shimast.KindForStatement && parent.AsForStatement().Initializer == node {
      return true
    }
  }
  return false
}

// losesParens reports whether what holds a parenthesized chain lays it out
// without the parentheses. The operand `??` of a conditional keeps them.
func losesParens(src string, node *shimast.Node) bool {
  chain := node.Expression()
  if !isChain(chain) || withoutParens(src, node) == node {
    return false
  }
  switch chainPlaceOf(chain) {
  case chainFlush:
    return syntaxParent(chain).Kind != shimast.KindConditionalExpression || !isBareNullishCoalescing(chain)
  case chainAssigned, chainInHead:
    return true
  }
  return false
}

// chainPlace is where a chain stands, which decides how its lines are indented.
type chainPlace uint8

const (
  // chainIndented indents every line behind the first one.
  chainIndented chainPlace = iota
  // chainFlush lines the operands up, because what holds the chain indents it.
  chainFlush
  // chainAssigned is chainFlush behind an operator that the chain moves away from.
  chainAssigned
  // chainInHead breaks together with the parentheses of a statement's head.
  chainInHead
  // chainInParens breaks inside the parentheses it needs, as in `!(a && b)`.
  chainInParens
)

func chainPlaceOf(node *shimast.Node) chainPlace {
  outer := withParens(node)
  parent := outer.Parent
  if parent == nil {
    return chainIndented
  }
  switch parent.Kind {
  case shimast.KindIfStatement, shimast.KindWhileStatement, shimast.KindDoStatement, shimast.KindSwitchStatement:
    return chainInHead
  case shimast.KindReturnStatement, shimast.KindThrowStatement, shimast.KindForStatement, shimast.KindArrowFunction:
    return chainFlush
  case shimast.KindConditionalExpression:
    if holder := syntaxParent(parent); holder != nil {
      switch holder.Kind {
      case shimast.KindReturnStatement, shimast.KindThrowStatement, shimast.KindCallExpression, shimast.KindNewExpression:
        return chainIndented
      }
    }
    return chainFlush
  case shimast.KindVariableDeclaration, shimast.KindPropertyDeclaration, shimast.KindPropertyAssignment:
    return chainAssigned
  case shimast.KindBinaryExpression:
    if assignment := parent.AsBinaryExpression(); assignment.Right == outer && isAssignmentOperator(assignment.OperatorToken.Kind) {
      return chainAssigned
    }
  case shimast.KindPrefixUnaryExpression, shimast.KindTypeOfExpression, shimast.KindVoidExpression,
    shimast.KindDeleteExpression, shimast.KindPropertyAccessExpression:
    return chainInParens
  case shimast.KindCallExpression, shimast.KindNewExpression:
    if parent.Expression() == outer {
      return chainInParens
    }
    if parent.Kind == shimast.KindCallExpression && parent.AsCallExpression().QuestionDotToken == nil &&
      identifierText(parent.Expression()) == "Boolean" && len(parent.Arguments()) == 1 {
      return chainFlush
    }
  }
  return chainIndented
}

// isPlain reports whether node can be taken apart: it stands on one line, holds
// no comment, for which a layout has no place, and is not in a statement body.
// There a chain over several lines would keep the whole callback from being laid
// out again.
func (ctx *PrintContext) isPlain(node *shimast.Node) bool {
  if ctx.inBody {
    return false
  }
  start, end := shimscanner.SkipTrivia(ctx.Source, node.Pos()), node.End()
  if ctx.plainStart <= start && end <= ctx.plainEnd {
    return true
  }
  gaps := commentGaps{src: ctx.Source, cursor: start}
  if hasLineBreak(ctx.Source[start:end]) || gaps.commentAround(node) || gapHasComment(ctx.Source, gaps.cursor, end) {
    return false
  }
  ctx.plainStart, ctx.plainEnd = start, end
  return true
}

// holdsJsx reports whether an operand of a chain is JSX. It needs parentheses
// that this printer does not add.
func holdsJsx(node *shimast.Node) bool {
  node = stripParens(node)
  if !isChain(node) {
    return isJsx(node)
  }
  chain := node.AsBinaryExpression()
  return holdsJsx(chain.Left) || holdsJsx(chain.Right)
}

// printChain renders a chain. The second return value is the `covered` flag: see
// PrintNode. The third one is false for a chain that stays as it is written.
func printChain(ctx *PrintContext, node *shimast.Node) (Doc, bool, bool) {
  if !isChain(node) || !ctx.isPlain(node) || !isChain(syntaxParent(node)) && holdsJsx(node) {
    return Doc{}, false, false
  }
  place := chainPlaceOf(node)
  parts, covered := printChainParts(ctx, node, place == chainInHead)
  unit, kept := ctx.indentUnit(), keepsRightSide(node)
  switch {
  case place == chainInHead:
    return Concat(parts...), covered, true
  case place == chainInParens:
    return Group(Indent(unit, Softline(), Concat(parts...)), Softline()), covered, true
  case place == chainFlush, place == chainAssigned && !kept, kept && !flattensLeft(node):
    return Group(parts...), covered, true
  }
  return Group(parts[0], Indent(unit, parts[1:]...)), covered, true
}

// printChainParts returns the first operand and then, in front of each further
// one, a space and its operator. The Line behind the operator belongs to the
// group around the parts, so that all of them break together.
func printChainParts(ctx *PrintContext, node *shimast.Node, inHead bool) ([]Doc, bool) {
  chain := node.AsBinaryExpression()
  var parts []Doc
  var covered bool
  if flattensLeft(node) {
    parts, covered = printChainParts(ctx, chain.Left, inHead)
  } else {
    var left Doc
    left, covered = PrintNode(ctx, chain.Left)
    parts = []Doc{Group(left)}
  }
  right, rightCovered := PrintNode(ctx, chain.Right)
  start := shimscanner.SkipTrivia(ctx.Source, chain.OperatorToken.Pos())
  operator := Text(ctx.Source[start:chain.OperatorToken.End()])
  part := Concat(operator, Line(), right)
  if ctx.angles == nil {
    ctx.angles = &angleBrackets{}
  }
  if keepsRightSide(node) || ctx.angles.closes(node) {
    part = Concat(operator, Text(" "), right)
  }
  // A lone operator breaks by itself, so a short last operand such as `- 1` does
  // not need a line only because something before it broke.
  if !(inHead && isLogicalChain(node)) && !isSameChainKind(node, syntaxParent(node)) &&
    !isSameChainKind(node, stripParens(chain.Left)) && !isSameChainKind(node, stripParens(chain.Right)) {
    part = Group(part)
  }
  return append(parts, Text(" "), part), covered && rightCovered
}

// isSameChainKind reports whether other is a chain that Prettier's tree gives the
// same type as node: logical, or not.
func isSameChainKind(node, other *shimast.Node) bool {
  return isChain(other) && isLogicalChain(node) == isLogicalChain(other)
}

// printPrefixed renders an operator or `await` with the expression behind it, or
// `!` behind one. The third return value is false for a node that holds nothing
// to lay out.
func printPrefixed(ctx *PrintContext, node *shimast.Node) (Doc, bool, bool) {
  operand := prefixedOperand(node)
  if operand == nil || !ctx.isPlain(node) {
    return Doc{}, false, false
  }
  doc, covered := printNodeAroundChildren(ctx, node, []*shimast.Node{operand})
  return doc, covered, true
}

// prefixedOperand returns what an operator of one operand, `await` or a non-null
// `!` applies to, or nil for another node.
func prefixedOperand(node *shimast.Node) *shimast.Node {
  switch node.Kind {
  case shimast.KindPrefixUnaryExpression:
    unary := node.AsPrefixUnaryExpression()
    if unary.Operator == shimast.KindPlusPlusToken || unary.Operator == shimast.KindMinusMinusToken {
      return nil
    }
    return unary.Operand
  case shimast.KindTypeOfExpression, shimast.KindVoidExpression, shimast.KindDeleteExpression,
    shimast.KindAwaitExpression, shimast.KindNonNullExpression:
    return node.Expression()
  }
  return nil
}
