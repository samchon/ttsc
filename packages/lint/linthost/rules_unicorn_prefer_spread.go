// unicorn/prefer-spread: `[...items]` copies and joins arrays in one form, where
// `Array.from(items)`, `items.concat(others)`, `items.slice()`,
// `items.toSpliced()` and `text.split("")` are five.
//
// The names of the methods decide, as upstream, so a string with `concat` or
// `slice` is reported too. A receiver that the source shows to be no array
// passes `concat`: a text, a sum, the result of `join()` and a name in the case
// of a class. `slice` ignores the names that usually hold binary data.
//
// `concat` spreads an array and adds any other value, and only the source can
// tell which one an argument is. The fix therefore takes the leading arguments
// whose kind it shows. Before an unknown one, suggestions offer each reading.
// `split("")` cuts a character of two code units in half, so it is fixed only
// for a known text without one. A comment that would be lost withholds a fix.
//
// Unlike upstream, a receiver in an optional chain passes: `a?.b.concat(c)` may
// be `undefined`, which a spread refuses.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-spread.md
package linthost

import (
  "slices"
  "strings"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

type unicornPreferSpread struct{}

func (unicornPreferSpread) Name() string { return "unicorn/prefer-spread" }
func (unicornPreferSpread) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferSpread) Check(ctx *Context, node *shimast.Node) {
  callee := stripParens(node.Expression())
  if callee.Kind != shimast.KindPropertyAccessExpression || node.AsCallExpression().QuestionDotToken != nil {
    return
  }
  object, arguments := callee.Expression(), node.Arguments()
  if callee.Flags&shimast.NodeFlagsOptionalChain != 0 || object.Kind == shimast.KindSuperKeyword ||
    touchesSyntaxError(ctx.File, node) || slices.ContainsFunc(arguments, unicornIsMissing) {
    return
  }
  method := identifierText(callee.Name())
  if method == "concat" {
    unicornPreferSpreadOverConcat(ctx, node, callee)
    return
  }
  if len(arguments) > 1 || slices.ContainsFunc(arguments, unicornIsSpread) {
    return
  }
  isLiteral := stripParens(object).Kind == shimast.KindArrayLiteralExpression
  switch {
  case method == "from" && len(arguments) == 1:
    if stripParens(arguments[0]).Kind != shimast.KindObjectLiteralExpression && readsGlobalMember(ctx, callee, "Array", "from") {
      ctx.ReportFix(node, "Prefer the spread operator over `Array.from(…)`.", unicornSpreadOfFrom(ctx, node)...)
    }
  case method == "slice" && !isLiteral && !unicornIsBinaryData(object):
    if len(arguments) == 0 || stripParens(arguments[0]).Kind == shimast.KindNumericLiteral && numericLiteralText(stripParens(arguments[0])) == "0" {
      ctx.ReportFix(callee.Name(), "Prefer the spread operator over `Array#slice()`.", unicornSpreadOfReceiver(ctx, node, false)...)
    }
  case method == "toSpliced" && !isLiteral && len(arguments) == 0:
    ctx.ReportFix(callee.Name(), "Prefer the spread operator over `Array#toSpliced()`.", unicornSpreadOfReceiver(ctx, node, false)...)
  case method == "split" && len(arguments) == 1:
    separator := stripParens(arguments[0])
    if kind := staticKindOf(ctx, object); separator.Kind != shimast.KindStringLiteral || stringLiteralText(separator) != "" ||
      kind != unknownKind && kind != textKind {
      return
    }
    const message = "Prefer the spread operator over `String#split('')`."
    if text, known := staticTextOf(ctx, object); known && !strings.ContainsFunc(text, unicornMayBeTwoUnits) {
      if fix := unicornSpreadOfReceiver(ctx, node, false); fix != nil {
        ctx.ReportFix(callee.Name(), message, fix...)
        return
      }
    }
    ctx.ReportSuggestion(callee.Name(), message, "Use `...` operator.", unicornSpreadOfReceiver(ctx, node, true)...)
  }
}

// unicornIsMissing reports whether argument is the gap in `f(, a)`, which the
// parser accepts.
func unicornIsMissing(argument *shimast.Node) bool { return argument.Kind == shimast.KindOmittedExpression }

func unicornIsSpread(argument *shimast.Node) bool { return argument.Kind == shimast.KindSpreadElement }

// unicornMayBeTwoUnits reports whether a character is one of two code units, or
// the mark of a half that has no character of its own.
func unicornMayBeTwoUnits(character rune) bool {
  return character > 0xFFFF || character == utf8.RuneError
}

// unicornIsBinaryData reports whether node has a `slice` that a spread cannot
// replace: a new buffer or typed array, or a name that usually holds one.
func unicornIsBinaryData(node *shimast.Node) bool {
  node = stripParens(node)
  if node.Kind == shimast.KindNewExpression {
    name := identifierText(stripParens(node.Expression()))
    return (strings.HasSuffix(name, "Array") || strings.HasSuffix(name, "ArrayBuffer")) && slices.Contains(unicornNoInstanceofBuiltinsStrict, name)
  }
  return node.Kind == shimast.KindThisKeyword || slices.Contains([]string{"arrayBuffer", "blob", "buffer", "file"}, identifierText(node))
}

// unicornSpreadOfFrom returns the fix of `Array.from(items)`, or nil when it
// would lose a comment or a type argument.
func unicornSpreadOfFrom(ctx *Context, call *shimast.Node) []TextEdit {
  source, argument := ctx.File.Text(), call.Arguments()[0]
  start, end := tokenRange(ctx.File, call)
  from, to := tokenRange(ctx.File, argument)
  open, close := "[...", "]"
  if literal := stripParens(argument); literal.Kind == shimast.KindArrayLiteralExpression {
    from, to = tokenRange(ctx.File, literal)
    open, close = "", ""
  }
  if call.AsCallExpression().TypeArguments != nil || hasCommentBetween(source, start, from) || hasCommentBetween(source, to, end) {
    return nil
  }
  return []TextEdit{{Pos: start, End: end, Text: unicornBracketGuard(ctx, call) + open + source[from:to] + close}}
}

// unicornSpreadOfReceiver returns the edits that write `[...items]` over
// `items.method(…)`. Unless anyway is set, it returns nil when a comment would
// be lost.
func unicornSpreadOfReceiver(ctx *Context, call *shimast.Node, anyway bool) []TextEdit {
  source, callee := ctx.File.Text(), stripParens(call.Expression())
  if !anyway && (hasCommentBetween(source, callee.Expression().End(), callee.End()) || hasCommentBetween(source, call.Expression().End(), call.End())) {
    return nil
  }
  start, _ := tokenRange(ctx.File, callee.Expression())
  open := TextEdit{Pos: start, End: start, Text: unicornBracketGuard(ctx, call) + "[..."}
  return append([]TextEdit{open}, unicornWithoutMethodCall(call, "]")...)
}

// unicornWithoutMethodCall returns the edits that leave the receiver of call,
// with text behind it.
func unicornWithoutMethodCall(call *shimast.Node, text string) []TextEdit {
  whole := call.Expression()
  callee := stripParens(whole)
  receiverEnd := callee.Expression().End()
  if whole == callee {
    return []TextEdit{{Pos: receiverEnd, End: call.End(), Text: text}}
  }
  return []TextEdit{{Pos: receiverEnd, End: callee.End(), Text: text}, {Pos: whole.End(), End: call.End()}}
}

// unicornBracketGuard returns the `;` that a `[` in front of node needs, when
// the statement above has none and would take the bracket as a member access.
func unicornBracketGuard(ctx *Context, node *shimast.Node) string {
  start, _ := tokenRange(ctx.File, node)
  for node.Kind != shimast.KindExpressionStatement {
    node = node.Parent
    if node == nil || shimscanner.SkipTrivia(ctx.File.Text(), node.Pos()) != start {
      return ""
    }
  }
  if !node.Parent.CanHaveStatements() {
    return ""
  }
  statements := node.Parent.Statements()
  if index := slices.Index(statements, node); index > 0 && lacksSemicolon(ctx.File.Text(), statements[index-1]) {
    return ";"
  }
  return ""
}

// unicornConcatForm is how a new array takes an argument of `concat`.
type unicornConcatForm int

const (
  unicornConcatAdds unicornConcatForm = iota
  unicornConcatSpreads
  unicornConcatTests
)

// unicornConcatArgument is an argument that moves into the new array.
type unicornConcatArgument struct {
  node *shimast.Node
  form unicornConcatForm
}

// unicornPreferSpreadOverConcat reports a call of `concat`.
func unicornPreferSpreadOverConcat(ctx *Context, call, callee *shimast.Node) {
  if kind := staticKindOf(ctx, callee.Expression()); kind != unknownKind && kind != arrayKind || unicornIsNoArrayByName(callee.Expression()) {
    return
  }
  const message = "Prefer the spread operator over `Array#concat(…)`."
  arguments := call.Arguments()
  known := unicornKnownConcatArguments(ctx, arguments)
  if len(known) != 0 || len(arguments) == 0 {
    edits, lossless := unicornSpreadOfConcat(ctx, call, known)
    if !lossless {
      edits = nil
    }
    ctx.ReportFix(callee.Name(), message, edits...)
    return
  }
  first, rest := arguments[0], arguments[1:]
  if unicornIsSpread(first) {
    ctx.Report(callee.Name(), message)
    return
  }
  known = unicornKnownConcatArguments(ctx, rest)
  suggest := func(title string, moved ...unicornConcatArgument) Suggestion {
    edits, _ := unicornSpreadOfConcat(ctx, call, moved)
    return Suggestion{Title: title, Edits: edits}
  }
  withFirst := func(form unicornConcatForm) []unicornConcatArgument {
    return append([]unicornConcatArgument{{first, form}}, known...)
  }
  suggestions := []Suggestion{
    suggest("First argument is an `array`.", withFirst(unicornConcatSpreads)...),
    suggest("First argument is not an `array`.", withFirst(unicornConcatAdds)...),
  }
  if !unicornMayHaveEffect(first) {
    suggestions = append(suggestions, suggest("Test first argument with `Array.isArray(…)`.", withFirst(unicornConcatTests)...))
  }
  if len(known) < len(rest) && !slices.ContainsFunc(rest, unicornIsSpread) {
    all := make([]unicornConcatArgument, len(arguments))
    for i, argument := range arguments {
      all[i] = unicornConcatArgument{argument, unicornConcatSpreads}
      if kind := staticKindOf(ctx, argument); kind != unknownKind && kind != arrayKind {
        all[i].form = unicornConcatAdds
      }
    }
    suggestions = append(suggestions, suggest("Spread all unknown arguments.", all...))
  }
  ctx.ReportFixSuggestions(callee.Name(), message, nil, suggestions...)
}

// unicornIsNoArrayByName reports whether node reads as something else than an
// array: `Buffer`, `x.Buffer`, or the text of `x.join(y)`.
func unicornIsNoArrayByName(node *shimast.Node) bool {
  node = stripParens(node)
  if node.Kind == shimast.KindCallExpression {
    callee := stripParens(node.Expression())
    return callee.Kind == shimast.KindPropertyAccessExpression && identifierText(callee.Name()) == "join" && len(node.Arguments()) <= 1
  }
  if node.Kind == shimast.KindPropertyAccessExpression {
    node = node.Name()
  }
  name := identifierText(node)
  return len(name) > 1 && name[0] >= 'A' && name[0] <= 'Z' && strings.ToUpper(name) != name
}

// unicornKnownConcatArguments returns the leading arguments whose kind the
// source shows.
func unicornKnownConcatArguments(ctx *Context, arguments []*shimast.Node) []unicornConcatArgument {
  known := []unicornConcatArgument{}
  for _, argument := range arguments {
    // The kind of `...x` is unknown as well.
    switch staticKindOf(ctx, argument) {
    case unknownKind:
      return known
    case arrayKind:
      known = append(known, unicornConcatArgument{argument, unicornConcatSpreads})
    default:
      known = append(known, unicornConcatArgument{argument, unicornConcatAdds})
    }
  }
  return known
}

// unicornMayHaveEffect reports whether evaluating node twice may do more than
// evaluating it once.
func unicornMayHaveEffect(node *shimast.Node) bool {
  found := false
  walkDescendants(node, func(inner *shimast.Node) {
    switch inner.Kind {
    case shimast.KindCallExpression, shimast.KindNewExpression, shimast.KindTaggedTemplateExpression, shimast.KindAwaitExpression,
      shimast.KindYieldExpression, shimast.KindDeleteExpression, shimast.KindPostfixUnaryExpression:
      found = true
    case shimast.KindPrefixUnaryExpression:
      operator := inner.AsPrefixUnaryExpression().Operator
      found = found || operator == shimast.KindPlusPlusToken || operator == shimast.KindMinusMinusToken
    case shimast.KindBinaryExpression:
      found = found || isAssignmentExpression(inner)
    }
  })
  return found
}

// unicornSpreadOfConcat returns the edits that move the leading arguments of
// call into an array with its receiver, and whether they keep every comment. A
// call whose arguments all move is gone.
func unicornSpreadOfConcat(ctx *Context, call *shimast.Node, moved []unicornConcatArgument) ([]TextEdit, bool) {
  source, arguments := ctx.File.Text(), call.Arguments()
  callee := stripParens(call.Expression())
  receiver, lossless := callee.Expression(), true
  drop := func(from, to int) { lossless = lossless && !hasCommentBetween(source, from, to) }

  // What stands between the arguments goes.
  at := call.Expression().End()
  for _, argument := range moved {
    start, end := tokenRange(ctx.File, argument.node)
    drop(at, start)
    at = end
  }
  rest := 0
  if len(moved) == len(arguments) {
    drop(receiver.End(), callee.End())
    drop(at, call.End())
  } else {
    comma := shimscanner.SkipTrivia(source, at)
    drop(at, comma)
    rest = shimscanner.SkipTriviaEx(source, comma+1, &shimscanner.SkipTriviaOptions{StopAtComments: true})
  }

  added, endsInComma := unicornConcatElements(ctx, moved, drop)
  literal := stripParens(receiver)
  isLiteral := literal.Kind == shimast.KindArrayLiteralExpression
  start, _ := tokenRange(ctx.File, receiver)
  edits, behind := []TextEdit{}, ""
  switch {
  case !isLiteral:
    if added != "" {
      added = ", " + added
    }
    edits, behind = append(edits, TextEdit{Pos: start, End: start, Text: unicornBracketGuard(ctx, call) + "[..."}), added+"]"
  case added != "":
    if unicornTrailingComma(source, literal) >= 0 {
      added = " " + added
      if !endsInComma {
        added += ","
      }
    } else if len(literal.Elements()) != 0 {
      added = ", " + added
    }
    edits = append(edits, TextEdit{Pos: literal.End() - 1, End: literal.End() - 1, Text: added})
  }
  if rest == 0 {
    return append(edits, unicornWithoutMethodCall(call, behind)...), lossless
  }
  if behind != "" {
    edits = append(edits, TextEdit{Pos: receiver.End(), End: receiver.End(), Text: behind})
  }
  first, _ := tokenRange(ctx.File, arguments[0])
  return append(edits, TextEdit{Pos: first, End: rest}), lossless
}

// unicornConcatElements returns the elements that moved becomes in an array
// literal, and whether they end in the comma of an array literal among them. It
// tells drop every range of the source that it leaves out.
func unicornConcatElements(ctx *Context, moved []unicornConcatArgument, drop func(from, to int)) (text string, endsInComma bool) {
  source := ctx.File.Text()
  isEmpty := func(node *shimast.Node) bool {
    literal := stripParens(node)
    return literal.Kind == shimast.KindArrayLiteralExpression && len(literal.Elements()) == 0
  }
  last := len(moved) - 1
  for last > 0 && isEmpty(moved[last].node) {
    last--
  }
  parts := []string{}
  for i, argument := range moved {
    start, end := tokenRange(ctx.File, argument.node)
    whole, literal := source[start:end], stripParens(argument.node)
    if isEmpty(literal) {
      drop(start, end)
      continue
    }
    if literal.Kind == shimast.KindArrayLiteralExpression {
      open, close := tokenRange(ctx.File, literal)
      hasHoles := slices.ContainsFunc(literal.Elements(), func(element *shimast.Node) bool { return element.Kind == shimast.KindOmittedExpression })
      if hasHoles || !hasCommentBetween(source, start, open) && !hasCommentBetween(source, close, end) {
        drop(start, open)
        drop(close, end)
        elementsEnd, comma := close-1, unicornTrailingComma(source, literal)
        if comma >= 0 && i != last {
          drop(comma, close)
          elementsEnd = comma
        }
        endsInComma = comma >= 0 && i == last
        parts = append(parts, source[open+1:elementsEnd])
        continue
      }
    }
    switch argument.form {
    case unicornConcatSpreads:
      whole = "..." + whole
    case unicornConcatTests:
      whole = "...(Array.isArray(" + whole + ") ? " + whole + " : [" + whole + "])"
    }
    parts = append(parts, whole)
  }
  return strings.Join(parts, ", "), endsInComma
}

// unicornTrailingComma returns the offset of the comma before the closing
// bracket of an array literal, or -1.
func unicornTrailingComma(source string, literal *shimast.Node) int {
  elements := literal.Elements()
  if len(elements) == 0 {
    return -1
  }
  if comma := shimscanner.SkipTrivia(source, elements[len(elements)-1].End()); source[comma] == ',' {
    return comma
  }
  return -1
}

func init() {
  Register(unicornPreferSpread{})
}
