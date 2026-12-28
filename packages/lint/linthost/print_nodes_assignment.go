package linthost

import (
  "slices"
  "strings"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// This file ports where Prettier breaks between a name and its value
// (print/assignment.js). A value moves to a line of its own when it has no better
// place to break, and otherwise breaks inside its brackets.

// valueLayout is how a value shares the lines of the `=` or `:` in front of it.
type valueLayout uint8

const (
  // valueStays leaves the value beside the operator.
  valueStays valueLayout = iota
  // valueMoves breaks behind the operator as soon as the line is too long.
  valueMoves
  // valueFlows breaks there only when the text up to the first possible break in
  // the value is too long.
  valueFlows
)

// valueLayoutOf ports chooseLayout for the values this printer can judge, and
// leaves any other one beside its operator. shortKey marks a property whose name
// is so short that a line of its own would gain nothing.
func valueLayoutOf(ctx *PrintContext, value *shimast.Node, shortKey bool) valueLayout {
  if isRequireCall(value) {
    return valueStays
  }
  test := value
  if value.Kind == shimast.KindConditionalExpression {
    test = stripParens(value.AsConditionalExpression().Condition)
  }
  if isChain(test) && !keepsRightSide(test) {
    return valueMoves
  }
  if shortKey {
    return valueStays
  }
  inner := value
  for operand := inner; operand != nil; operand = prefixedOperand(operand) {
    inner = operand
  }
  switch {
  case inner.Kind == shimast.KindStringLiteral, isLongImport(inner), breaksPoorly(ctx, inner):
    return valueMoves
  case value.Kind == shimast.KindObjectLiteralExpression, value.Kind == shimast.KindArrayLiteralExpression,
    value.Kind == shimast.KindConditionalExpression, isChain(value), isJudged(inner):
    return valueFlows
  }
  return valueStays
}

// isLongImport reports `import("…")`, which never breaks inside its parentheses.
func isLongImport(node *shimast.Node) bool {
  return node.Kind == shimast.KindCallExpression && node.Expression().Kind == shimast.KindImportKeyword &&
    len(node.Arguments()) == 1 && node.Arguments()[0].Kind == shimast.KindStringLiteral
}

// isJudged reports a value whose possible breaks this printer knows: a name, and a
// call or `new` whose callee has none.
func isJudged(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindCallExpression:
    return !isMemberChain(node) && !isRequireCall(node) && holdsNoBreak(node.Expression())
  case shimast.KindNewExpression:
    return holdsNoBreak(node.Expression())
  }
  return holdsNoBreak(node)
}

// holdsNoBreak reports a name or a path of names, which only fits or does not.
func holdsNoBreak(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindIdentifier, shimast.KindThisKeyword, shimast.KindSuperKeyword, shimast.KindMetaProperty,
    shimast.KindNullKeyword, shimast.KindRegularExpressionLiteral:
    return true
  case shimast.KindPropertyAccessExpression, shimast.KindNonNullExpression:
    return holdsNoBreak(node.Expression())
  case shimast.KindElementAccessExpression:
    return node.AsElementAccessExpression().ArgumentExpression.Kind == shimast.KindNumericLiteral && holdsNoBreak(node.Expression())
  case shimast.KindCallExpression:
    return len(node.Arguments()) == 0 && holdsNoBreak(node.Expression())
  }
  return false
}

// breaksPoorly ports isPoorlyBreakableMemberOrCallChain: a path of members and
// calls whose calls have no argument or a short one.
func breaksPoorly(ctx *PrintContext, node *shimast.Node) bool {
  for deep := false; ; deep = true {
    switch node.Kind {
    case shimast.KindIdentifier, shimast.KindThisKeyword:
      return deep
    case shimast.KindCallExpression:
      call := node.AsCallExpression()
      if arguments := node.Arguments(); isMemberChain(node) || len(arguments) > 1 ||
        len(arguments) == 1 && !isLoneShortArgument(ctx, arguments[0]) || hasComplexTypeArguments(call.TypeArguments) {
        return false
      }
    case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression,
      shimast.KindNonNullExpression, shimast.KindParenthesizedExpression:
    default:
      return false
    }
    node = node.Expression()
  }
}

// hasComplexTypeArguments ports isCallExpressionWithComplexTypeArguments.
func hasComplexTypeArguments(list *shimast.NodeList) bool {
  if list == nil || len(list.Nodes) == 0 {
    return false
  }
  switch list.Nodes[0].Kind {
  case shimast.KindUnionType, shimast.KindIntersectionType, shimast.KindTypeLiteral:
    return true
  }
  return len(list.Nodes) > 1
}

// isLoneShortArgument ports the predicate of the same name: an only argument of at
// most a quarter of the width, which gains nothing from a line of its own.
func isLoneShortArgument(ctx *PrintContext, node *shimast.Node) bool {
  fits := func(text string) bool { return 4*utf8.RuneCountInString(text) <= ctx.Opts.PrintWidth }
  switch node.Kind {
  case shimast.KindThisKeyword, shimast.KindNumericLiteral, shimast.KindBigIntLiteral,
    shimast.KindTrueKeyword, shimast.KindFalseKeyword, shimast.KindNullKeyword:
    return true
  case shimast.KindIdentifier:
    return fits(node.Text())
  case shimast.KindStringLiteral:
    return fits(ctx.Source[shimscanner.SkipTrivia(ctx.Source, node.Pos()):node.End()])
  case shimast.KindRegularExpressionLiteral:
    text := node.Text()
    return fits(text[1:max(1, strings.LastIndexByte(text, '/'))])
  case shimast.KindNoSubstitutionTemplateLiteral:
    text := ctx.Source[shimscanner.SkipTrivia(ctx.Source, node.Pos()):node.End()]
    return !hasLineBreak(text) && fits(strings.Trim(text, "`"))
  case shimast.KindPrefixUnaryExpression, shimast.KindTypeOfExpression, shimast.KindVoidExpression, shimast.KindDeleteExpression:
    operand := prefixedOperand(node)
    return operand != nil && isLoneShortArgument(ctx, operand)
  case shimast.KindCallExpression:
    return len(node.Arguments()) == 0 && node.Expression().Kind == shimast.KindIdentifier &&
      fits(node.Expression().Text()+"()")
  }
  return false
}

// chainLink is one step of a path of members and calls, from its first name on.
type chainLink struct {
  node                 *shimast.Node
  call, member, number bool
}

// isMemberChain reports the calls that Prettier lays out with one `.name()` on each
// line, as print/member-chain.js counts them. This printer has no such layout.
func isMemberChain(node *shimast.Node) bool {
  isMember := func(node *shimast.Node) bool {
    return node.Kind == shimast.KindPropertyAccessExpression || node.Kind == shimast.KindElementAccessExpression
  }
  if node.Kind != shimast.KindCallExpression || !isMember(node.Expression()) {
    return false
  }
  var links []chainLink
  for current := node; ; {
    link := chainLink{node: current}
    if current.Kind == shimast.KindCallExpression {
      callee := stripParens(current.Expression())
      link.call = true
      if !isMember(callee) && callee.Kind != shimast.KindCallExpression {
        links = append(links, link)
        break
      }
    } else if isMember(current) {
      link.member = true
      link.number = current.Kind == shimast.KindElementAccessExpression &&
        current.AsElementAccessExpression().ArgumentExpression.Kind == shimast.KindNumericLiteral
    } else if current.Kind != shimast.KindNonNullExpression {
      links = append(links, link)
      break
    }
    links = append(links, link)
    current = stripParens(current.Expression())
  }
  slices.Reverse(links)

  // The first group is the name with the calls and indexes directly behind it,
  // and the members up to the one that is called.
  next := 1
  for next < len(links) && (links[next].call || links[next].number || links[next].node.Kind == shimast.KindNonNullExpression) {
    next++
  }
  if !links[0].call {
    for next+1 < len(links) && links[next].member && links[next+1].member {
      next++
    }
  }
  first, groups := links[:next], 1
  called, open := false, false
  for _, link := range links[next:] {
    if called && link.member && !link.number {
      groups++
      called, open = false, false
    }
    called, open = called || link.call, true
  }
  if open {
    groups++
  }
  if groups < 2 {
    return false
  }
  cutoff := 2
  if mergesFirstCall(first, links[next]) {
    cutoff = 3
  }
  return groups > cutoff
}

// mergesFirstCall ports shouldNotWrap: behind `this` or the name of a factory, as in
// `Object.keys(x)`, the first call stays on the line of the name.
func mergesFirstCall(first []chainLink, next chainLink) bool {
  isFactory := func(name string) bool {
    return name != "" && (name[0] >= 'A' && name[0] <= 'Z' || strings.Trim(name, "$_") == "")
  }
  computed := next.node.Kind == shimast.KindElementAccessExpression
  last := first[len(first)-1]
  if len(first) == 1 {
    return last.node.Kind == shimast.KindThisKeyword ||
      last.node.Kind == shimast.KindIdentifier && (computed || isFactory(last.node.Text()))
  }
  return last.node.Kind == shimast.KindPropertyAccessExpression && last.node.Name().Kind == shimast.KindIdentifier &&
    (computed || isFactory(last.node.Name().Text()))
}

// printAssignedMember renders a property whose value stands on a line of its own or
// moves there. The third return value is false for any other property.
func printAssignedMember(ctx *PrintContext, node *shimast.Node) (Doc, bool, bool) {
  if node.Kind != shimast.KindPropertyAssignment || ctx.inBody {
    return Doc{}, false, false
  }
  value := withoutParens(ctx.Source, node.Initializer())
  start := shimscanner.SkipTrivia(ctx.Source, node.Initializer().Pos())
  head := ctx.Source[shimscanner.SkipTrivia(ctx.Source, node.Pos()):node.Initializer().Pos()]
  if hasLineBreak(head) {
    return Doc{}, false, false
  }
  separator := Line()
  if hasLineBreak(ctx.Source[node.Initializer().Pos():start]) {
    // An author's break stays, as it does in every chain.
    separator = Hardline()
  } else {
    shortKey := head[0] != '[' && displayWidth(strings.TrimRight(head, ": \t")) < ctx.indentUnit()+3
    if valueLayoutOf(ctx, value, shortKey) != valueMoves {
      return Doc{}, false, false
    }
  }
  doc, covered := PrintNode(ctx, value)
  return Concat(Text(head), Group(Indent(ctx.indentUnit(), separator, doc))), covered, true
}
