package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// printCallExpression renders a CallExpression with width-aware
// argument reflow. The callee, optional question token (`?.`) and
// optional type-argument list are emitted verbatim — only the
// argument list participates in reflow.
//
// Flat:    `foo(a, b, c)`
// Broken:  `foo(
//
//     a,
//     b,
//     c,
//  )`
//
// Type arguments (`foo<A, B>(x)`) are preserved verbatim. Trailing
// commas on type arguments are intentionally avoided — Prettier omits
// them too (see prettier#10353).
//
// The second return value is the `covered` flag: see PrintNode. The
// callee, optional `?.` token and type arguments are verbatim, so a
// multi-line callee taints coverage just as a multi-line argument does. So do
// multi-line type arguments (see printTypeArguments).
func printCallExpression(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  call := node.AsCallExpression()
  parts := []Doc{}
  covered := true
  if call.Expression != nil {
    callee, calleeCovered := verbatim(ctx, call.Expression), !nodeSpansMultipleLines(ctx, call.Expression)
    if breaksInCallee(node) {
      callee, calleeCovered = printCalleePath(ctx, call.Expression)
    }
    parts = append(parts, callee)
    covered = covered && calleeCovered
  }
  // Question-dot for optional call: `foo?.(x)`. The token byte range
  // lives between Expression.End() and the open paren; copy
  // verbatim if present.
  if call.QuestionDotToken != nil {
    parts = append(parts, verbatim(ctx, call.QuestionDotToken))
  }
  if call.TypeArguments != nil {
    // The copied range covers the `<A, B>` punctuation and members.
    doc, typesCovered := printTypeArguments(ctx, node, call.TypeArguments)
    parts = append(parts, doc)
    covered = covered && typesCovered
  }
  if hasNilEntry(call.Arguments) {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  // A comment in an argument gap (`foo(a, /* c */ b)`) would be dropped by the
  // freshly minted `, ` separators in printArgList. The top-level print-width
  // scan only masks a *direct* child's comments, so a comment inside a NESTED
  // call's argument list slips through and is lost on reflow. Self-guard the
  // way the object/array printers do: bail to verbatim and report UNCOVERED so
  // an enclosing reflow abstains too. Uncovered must be hard `false`, not
  // `!nodeSpansMultipleLines`: a single-line comment-bearing call would
  // otherwise report covered and let the outer reflow break around it, moving
  // the verbatim node off its line (the assertFormatUnchanged contract).
  if listHasInterItemComments(ctx, node) {
    return verbatim(ctx, node), false
  }
  if joinsArguments(node) {
    docs := make([]Doc, 0, len(call.Arguments.Nodes))
    for _, argument := range call.Arguments.Nodes {
      doc, argumentCovered := PrintNode(ctx, argument)
      covered = covered && argumentCovered
      docs = append(docs, doc)
    }
    return Concat(append(parts, Text("("), Join(Text(", "), docs), Text(")"))...), covered
  }
  // Prettier never appends a trailing comma inside a dynamic
  // `import(...)`, so the printer's reflow must agree with
  // format/trailing-comma's same exception (see isDynamicImportCall).
  addComma := ctx.allowsCallArgumentTrailingComma() && !isDynamicImportCall(call)
  // A decorator's call hugs its last argument even past leading callbacks
  // (`@OneToMany(() => P, (p) => p.c, { … })`); a plain call explodes there.
  decoratorCall := node.Parent != nil && node.Parent.Kind == shimast.KindDecorator
  // A test-framework call (`test("desc", () => { … })`) hugs its callback even
  // when the description string pushes the opening line past printWidth, so the
  // exploded fallback is dropped for it. See isTestCall.
  argDoc, argCovered := printArgList(ctx, call.Arguments, addComma, decoratorCall, isTestCall(node))
  parts = append(parts, argDoc)
  return Concat(parts...), covered && argCovered
}

// isModuleCall ports the first exception of print/call-expression.js: `import("…")`
// and the calls of `require` and `resolve` that name one module.
func isModuleCall(node *shimast.Node) bool {
  if node.Kind != shimast.KindCallExpression || node.AsCallExpression().QuestionDotToken != nil ||
    len(node.Arguments()) != 1 || node.Arguments()[0].Kind != shimast.KindStringLiteral {
    return false
  }
  callee := node.Expression()
  switch calleeChain(callee) {
  case "require", "require.resolve", "require.resolve.paths":
    return true
  }
  return callee.Kind == shimast.KindImportKeyword ||
    callee.Kind == shimast.KindPropertyAccessExpression && callee.AsPropertyAccessExpression().QuestionDotToken == nil &&
      identifierText(callee.Name()) == "resolve" && callee.Expression().Kind == shimast.KindMetaProperty && callee.Expression().AsMetaProperty().KeywordToken == shimast.KindImportKeyword
}

// joinsArguments reports the calls whose arguments Prettier gives no lines of
// their own: isModuleCall, and those that isCommonsJsOrAMDCall names.
func joinsArguments(node *shimast.Node) bool {
  if isModuleCall(node) {
    return true
  }
  if node.AsCallExpression().QuestionDotToken != nil {
    return false
  }
  arguments := node.Arguments()
  isArray := func(index int) bool { return arguments[index].Kind == shimast.KindArrayLiteralExpression }
  switch identifierText(node.Expression()) {
  case "require":
    return len(arguments) > 1
  case "define":
    if node.Parent.Kind != shimast.KindExpressionStatement {
      return false
    }
    return len(arguments) == 1 || len(arguments) == 2 && isArray(0) ||
      len(arguments) == 3 && arguments[0].Kind == shimast.KindStringLiteral && isArray(1)
  }
  return false
}

// breaksInCallee reports the calls that Prettier prints neither as a member
// chain nor with a break in their arguments, and whose callee has more than two
// names. What is left to break is the path of the callee.
func breaksInCallee(node *shimast.Node) bool {
  callee := node.Expression()
  return callee.Kind == shimast.KindPropertyAccessExpression && callee.Expression().Kind != shimast.KindIdentifier &&
    (isModuleCall(node) || isTestCall(node))
}

// printCalleePath ports print/member.js for the callee of such a call: each name
// behind the first may begin a line, and the last one that can breaks first.
func printCalleePath(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node.Kind != shimast.KindPropertyAccessExpression {
    return verbatim(ctx, node), true
  }
  object, name := node.Expression(), node.Name()
  if gapHasComment(ctx.Source, object.End(), shimscanner.SkipTrivia(ctx.Source, name.Pos())) {
    return verbatim(ctx, node), false
  }
  doc, covered := printCalleePath(ctx, object)
  return Concat(doc, Group(Indent(ctx.indentUnit(), Softline(), Text("."+name.Text())))), covered
}

// printNewExpression renders a NewExpression. It mirrors the call
// expression printer; the only difference is the leading `new ` keyword
// and the optional argument list (NewExpression may omit args entirely,
// e.g. `new Foo`).
//
// The second return value is the `covered` flag: see PrintNode.
func printNewExpression(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  ne := node.AsNewExpression()
  parts := []Doc{Text("new ")}
  covered := true
  if ne.Expression != nil {
    parts = append(parts, verbatim(ctx, ne.Expression))
    covered = covered && !nodeSpansMultipleLines(ctx, ne.Expression)
  }
  if ne.TypeArguments != nil {
    doc, typesCovered := printTypeArguments(ctx, node, ne.TypeArguments)
    parts = append(parts, doc)
    covered = covered && typesCovered
  }
  // A comment in the `new`->constructee gap (`new /* c */ Foo`) or an argument
  // gap would be dropped by the minted `Text("new ")` / fresh separators — those
  // gaps are not AST children, so a nested new-expression's comment slips past
  // the top-level scan. Guard unconditionally (the no-args `new Foo` path mints
  // `new ` too), mirroring printCallExpression's unconditional guard. Report
  // UNCOVERED (hard `false`, not `!nodeSpansMultipleLines`) so an enclosing
  // reflow abstains rather than breaking around this single-line verbatim node.
  if listHasInterItemComments(ctx, node) {
    return verbatim(ctx, node), false
  }
  if ne.Arguments != nil {
    if hasNilEntry(ne.Arguments) {
      return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
    }
    argDoc, argCovered := printArgList(ctx, ne.Arguments, ctx.allowsCallArgumentTrailingComma(), false, false)
    parts = append(parts, argDoc)
    covered = covered && argCovered
  }
  return Concat(parts...), covered
}

// printTypeArguments copies the `<A, B>` of the call or `new` expression node.
//
// The copy keeps the columns its lines were written at. They stay right while
// node is what the reflow replaces, because its first line does not move. Inside
// another node the reflow may indent that line, so a list of several lines is
// uncovered there.
func printTypeArguments(ctx *PrintContext, node *shimast.Node, list *shimast.NodeList) (Doc, bool) {
  start, end := typeArgsStart(ctx.Source, list), typeArgsEnd(ctx.Source, list)
  if start < 0 || end < start {
    // `foo<>(a)`: no node marks where the brackets are.
    return Doc{}, false
  }
  doc := verbatimRange(ctx.Source, start, end)
  return doc, node == ctx.target || !hasLineBreak(ctx.Source[start:end])
}

// hasNilEntry reports whether any entry of `list` is a nil pointer.
// Per-node printers consult this before delegating to printArgList /
// printList — a nil child would render as an empty Doc and produce
// `(a, , b)` in the output. Bailing to verbatim is byte-safe.
func hasNilEntry(list *shimast.NodeList) bool {
  if list == nil {
    return false
  }
  for _, n := range list.Nodes {
    if n == nil {
      return true
    }
  }
  return false
}

// printArgList renders an argument node list. The shared printList
// handles the open-comma-close shape; this helper gathers the
// per-argument docs and threads each argument's `covered` flag up.
//
// When the final argument is a block-bodied callback or object literal,
// the list renders in the "last-argument hugging" shape (see
// printListHuggingLast): the callback's own body carries the multi-line
// layout, so the parens stay attached and the preceding arguments are
// not exploded onto their own lines. This is the Prettier behavior for
// `foo(x, () => { … })`.
// `addComma` is supplied by the caller (which honors `format.trailingComma`
// and the dynamic-import exception) rather than read here, so call and new
// expressions can diverge on the comma without printArgList knowing the
// callee. Call / new argument lists accepted trailing commas only in
// ES2017+, so Prettier's "es5" and "none" modes pass false; otherwise the
// printer would oscillate against format/trailing-comma on every cascade
// pass (rxjs hit this on ajax.ts and several operators / testing helpers).
func printArgList(ctx *PrintContext, list *shimast.NodeList, addComma bool, decoratorCall bool, forceHugLast bool) (Doc, bool) {
  if list == nil {
    return Text("()"), true
  }
  items := make([]Doc, 0, len(list.Nodes))
  covered := true
  for _, arg := range list.Nodes {
    doc, childCovered := PrintNode(ctx, arg)
    covered = covered && childCovered
    items = append(items, doc)
  }
  if isReactHookDepsCall(list.Nodes) {
    // Prettier joins these arguments and offers no other shape: the callback and
    // the dependencies each break inside their own brackets.
    return Concat(Text("("), Join(Text(", "), items), Text(")")), covered
  }
  // Last-argument hugging wins when both predicates match; first-arg
  // hugging only applies to the two-argument `callback, simpleArg` shape.
  // Decline last-arg hugging when a leading argument forces the call
  // multi-line on its own, so Prettier explodes the whole call rather than
  // hugging the last argument. Two leading shapes trigger that: a function
  // or arrow expression (`useMemo(() => x, [deps])`, even with an inline
  // expression body Prettier never hugs after it), and any argument whose
  // doc carries hard breaks (a block-bodied callback). A leading object or
  // array that merely fits flat does NOT decline — Prettier still hugs the
  // last argument there (`doConfigure({ … }, () => { … })`).
  // The useMemo/useEffect deps shape (`f(() => x, [deps])`) explodes its 2-arg
  // arrow+array one-per-line even under a decorator: Prettier's shouldExpandLastArg
  // declines `args.length === 2 && penultimate is ArrowFunction && last is Array`
  // unconditionally (it is NOT decorator-gated). The genuine decorator hug
  // (`@OneToMany(() => P, (p) => p.c, { … })`) is 3-arg, so isUseMemoArrowArrayShape
  // already returns false for it; a 2-or-more-callback composition is handled by
  // argListForcesFunctionBreak, and a block-bodied leading callback by
  // anyLeadingItemBreaks.
  hugLast := shouldHugLastArgument(list.Nodes) &&
    !anyLeadingItemBreaks(items) &&
    !isUseMemoArrowArrayShape(list.Nodes)
  // Two or more function/arrow arguments force the list to explode, one per
  // line, even when it would fit flat: Prettier always breaks a call carrying
  // multiple callbacks (`promise.then(() => a, () => b)`), the
  // function-composition rule. The sole exception is a decorator hugging a
  // huggable trailing argument (`@OneToMany(() => P, (p) => p.c, { … })`),
  // where the leading arrows stay inline and only the object breaks — so the
  // gate defers to hugLast off a decorator. See argListForcesFunctionBreak.
  forceFnBreak := argListForcesFunctionBreak(list.Nodes, decoratorCall)
  if forceFnBreak {
    hugLast = false
  }
  // A test-framework call always hugs its trailing callback (the description
  // string may overflow the open line); force the hug and drop the exploded
  // fallback via HugLastForce.
  if forceHugLast {
    hugLast = true
    forceFnBreak = false
  }
  hugFirst := !hugLast && !forceFnBreak && shouldHugFirstArgument(ctx, list.Nodes)
  hugLastBreakClose := hugLast && lastArgumentBreaksAfterArrow(ctx, list.Nodes)
  shape := listShape{
    OpenTok:           "(",
    CloseTok:          ")",
    Items:             items,
    Space:             false,
    AddComma:          addComma,
    HugLast:           hugLast,
    HugLastBreakClose: hugLastBreakClose,
    HugLastForce:      forceHugLast,
    HugFirst:          hugFirst,
    ForceBreak:        forceFnBreak,
    BlankBefore:       blankBeforeItems(ctx.Source, list.Nodes),
  }
  return printList(ctx, shape), covered
}

// lastArgumentBreaksAfterArrow reports the trailing arrow shape whose hugged
// layout keeps the opening line through `=>` but leaves the call's closing
// parenthesis on its own line after the expression body.
func lastArgumentBreaksAfterArrow(ctx *PrintContext, args []*shimast.Node) bool {
  if len(args) == 0 || args[len(args)-1] == nil ||
    args[len(args)-1].Kind != shimast.KindArrowFunction {
    return false
  }
  arrow := args[len(args)-1].AsArrowFunction()
  return arrow != nil && arrow.Body != nil && arrowBodyBreaksAfterArrow(ctx.arrowBody(arrow.Body))
}

// testCalleePatterns is Prettier's exact testCallCalleePatterns set (the dotted
// callee chains its isTestCallCallee matches). Matching the precise set, rather
// than "any base with a {only,skip,…} tail", avoids both over-matching
// (`test.each`, `it.todo` are NOT test calls) and under-matching (`test.fixme`,
// `test.describe.only` ARE).
var testCalleePatterns = map[string]bool{
  "it": true, "it.only": true, "it.skip": true,
  "describe": true, "describe.only": true, "describe.skip": true,
  "test": true, "test.only": true, "test.skip": true,
  "test.fixme": true, "test.step": true,
  "test.describe": true, "test.describe.only": true,
  "test.describe.skip": true, "test.describe.fixme": true,
  "test.describe.parallel": true, "test.describe.parallel.only": true,
  "test.describe.serial": true, "test.describe.serial.only": true,
  "skip": true, "xit": true, "xdescribe": true, "xtest": true,
  "fit": true, "fdescribe": true, "ftest": true,
}

// calleeChain builds the dotted member-access chain of a callee rooted at a
// plain identifier (`test.describe.only` becomes "test.describe.only"). A callee
// of any other shape (a computed or optional access, a call, `this`, a private
// name) gives a text that no name of testCalleePatterns equals.
func calleeChain(node *shimast.Node) string {
  if node.Kind == shimast.KindPropertyAccessExpression && node.AsPropertyAccessExpression().QuestionDotToken == nil {
    return calleeChain(node.Expression()) + "." + identifierText(node.Name())
  }
  return identifierText(node)
}

// testCalleeName reports whether `callee` is one of Prettier's recognized
// test-framework callees (see testCalleePatterns).
func testCalleeName(callee *shimast.Node) bool {
  return testCalleePatterns[calleeChain(callee)]
}

// isTestCall reports whether `node` is a test-framework call Prettier prints
// with its callback hugged regardless of width: `it(...)` / `test(...)` /
// `describe(...)` (and focus/skip variants) called with a string or template
// description and a trailing function/arrow. Prettier never explodes such a
// call's arguments, so the printer keeps the callback on the open-paren line
// even when the description string overflows printWidth (the callback's
// parameter count does not matter, verified against Prettier). Scoped to the
// two-argument form (the overwhelming shape); a three-argument timeout variant
// falls through to ordinary hugging.
func isTestCall(node *shimast.Node) bool {
  if node.Kind != shimast.KindCallExpression {
    return false
  }
  call := node.AsCallExpression()
  if call.QuestionDotToken != nil {
    return false
  }
  args := call.Arguments.Nodes
  // Prettier accepts a two- or three-argument test call (the third is a numeric
  // timeout): `it("name", () => { … })` and `it("name", () => { … }, 2500)`.
  if len(args) != 2 && len(args) != 3 {
    return false
  }
  switch args[0].Kind {
  case shimast.KindStringLiteral,
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindTemplateExpression:
  default:
    return false
  }
  if !testCalleeName(call.Expression) {
    return false
  }
  if len(args) == 3 {
    // The timeout argument must be numeric, and the callback a block-bodied
    // function/arrow taking at most one parameter (Prettier's
    // isFunctionOrArrowExpressionWithBody + parameter-count gate).
    if args[2].Kind != shimast.KindNumericLiteral {
      return false
    }
    return isBlockBodiedCallback(args[1]) && len(authoredNodes(args[1].Parameters())) <= 1
  }
  return isFunctionLikeArg(args[1])
}

// isBlockBodiedCallback reports whether a node is a function expression or an
// arrow with a block body (Prettier's isFunctionOrArrowExpressionWithBody).
func isBlockBodiedCallback(node *shimast.Node) bool {
  return node.Kind == shimast.KindFunctionExpression ||
    node.Kind == shimast.KindArrowFunction && node.AsArrowFunction().Body.Kind == shimast.KindBlock
}

// isFunctionLikeArg reports whether an argument is a function or arrow
// expression, the two shapes Prettier counts as "function" arguments.
func isFunctionLikeArg(node *shimast.Node) bool {
  return node.Kind == shimast.KindArrowFunction || node.Kind == shimast.KindFunctionExpression
}

// callArgsContainFunctionLike reports whether a CALL expression's own argument
// list carries a function/arrow argument. Prettier's function-composition test
// treats `foo.map((x) => x)` as a composed call, so a call carrying it
// alongside any second argument explodes. Only a call counts: Prettier's
// isCallExpression matches CallExpression / OptionalCallExpression but NOT a
// NewExpression, so `foo(new Bar(() => x), other)` is left inline.
func callArgsContainFunctionLike(node *shimast.Node) bool {
  return node.Kind == shimast.KindCallExpression && slices.ContainsFunc(node.Arguments(), isFunctionLikeArg)
}

// isFunctionCompositionArgs mirrors Prettier's predicate of the same name: a
// call with two or more arguments is "function composition" when either two of
// them are themselves functions/arrows, or one is a call/new whose own
// arguments include a function/arrow (`stream.pipe(map((x) => x), other)`).
// Prettier breaks such a list onto one-argument-per-line unconditionally.
func isFunctionCompositionArgs(args []*shimast.Node) bool {
  if len(args) <= 1 {
    return false
  }
  fnCount := 0
  for _, a := range args {
    if isFunctionLikeArg(a) {
      fnCount++
      if fnCount > 1 {
        return true
      }
    } else if callArgsContainFunctionLike(a) {
      return true
    }
  }
  return false
}

// argListForcesFunctionBreak reports whether a call's argument list must
// explode under Prettier's function-composition rule (see
// isFunctionCompositionArgs), which fires even when the call would fit on one
// line. A DECORATOR is exempt entirely: Prettier guards the rule with
// `path.parent.type !== "Decorator"` (printCallArguments in call-arguments.js),
// so `@ManyToOne(() => User, (u) => u.addresses)` stays flat when it fits and
// breaks only on width. Shared by printArgList (which sets ForceBreak) and the
// print-width rule (whose fit fast-path must not skip such a call when it is
// written flat in source).
func argListForcesFunctionBreak(args []*shimast.Node, decoratorCall bool) bool {
  if decoratorCall {
    return false
  }
  return isFunctionCompositionArgs(args)
}

// callForcesFunctionBreak reports whether a node is a call OR new expression
// that the multiple-callback rule forces to explode. Prettier's printCallArguments
// is shared by NewExpression (its function-composition break is gated only by
// `path.parent.type !== "Decorator"`, not by call-vs-new), so `new Foo(() => a,
// () => b)` explodes the same as a call. The print-width rule consults this so
// its flat-fit fast path does not leave such a call/new inline when the source
// wrote it on one line.
func callForcesFunctionBreak(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindCallExpression:
    return argListForcesFunctionBreak(node.Arguments(), node.Parent.Kind == shimast.KindDecorator)
  case shimast.KindNewExpression:
    return argListForcesFunctionBreak(node.Arguments(), false)
  }
  return false
}

// isUseMemoArrowArrayShape reports the ONE leading-argument shape Prettier
// declines last-argument hugging for: exactly two arguments where the first is
// an arrow function and the last is an array literal — the
// `useMemo(() => x, [deps])` / `useEffect(() => { … }, [deps])` shape.
// Prettier's shouldExpandLastArg (call-arguments.js:260-262) has NO general
// "a leading function declines hugging" rule; its only leading-argument clause
// is `args.length === 2 && penultimate is ArrowFunctionExpression && last is
// ArrayExpression`. A block-bodied leading callback is handled independently by
// anyLeadingItemBreaks (it `willBreak`), and two-or-more callbacks by
// argListForcesFunctionBreak, so a leading expression-bodied arrow before a
// non-array huggable last argument (`f((x) => g(x), { a: 1 })`) must still hug.
func isUseMemoArrowArrayShape(args []*shimast.Node) bool {
  if len(args) != 2 || args[0] == nil || args[1] == nil {
    return false
  }
  return args[0].Kind == shimast.KindArrowFunction &&
    args[1].Kind == shimast.KindArrayLiteralExpression
}

// isReactHookDepsCall reports the arguments of a React hook that Prettier never
// explodes (isReactHookCallWithDepsArray): a block-bodied arrow without
// parameters, then an array literal, as in `useEffect(() => { … }, [deps])`. A
// name may stand before them, as in `useImperativeHandle(ref, () => { … },
// [deps])`. A callback with a parameter (`subscribe((e) => { … }, [])`) is not
// this shape.
func isReactHookDepsCall(args []*shimast.Node) bool {
  if len(args) == 3 && args[0] != nil && args[0].Kind == shimast.KindIdentifier {
    args = args[1:]
  }
  if len(args) != 2 || args[0] == nil || args[1] == nil {
    return false
  }
  return args[1].Kind == shimast.KindArrayLiteralExpression &&
    args[0].Kind == shimast.KindArrowFunction && isBlockBodiedCallback(args[0]) &&
    len(args[0].Parameters()) == 0
}

// anyLeadingItemBreaks reports whether any item before the last carries a
// hard line break — it cannot render flat. Such an item (a block-bodied
// callback) forces the call multi-line on its own, so last-argument
// hugging must decline and let the whole list explode, matching Prettier's
// willBreak gate on the non-last arguments.
func anyLeadingItemBreaks(items []Doc) bool {
  for i := 0; i+1 < len(items); i++ {
    if _, ok := flatten(items[i]); !ok {
      return true
    }
  }
  return false
}

// shouldHugLastArgument reports whether the final entry of `args` is a shape
// Prettier keeps attached to the call's opening line: an object or array
// literal, a function expression, or an arrow function whose body has an
// expandable layout. A block/object/array body also hugs the closing paren; a
// call/conditional/JSX body breaks after `=>` and closes the outer list on its
// own line. A cast around such a shape hugs as the shape does. Hugging only
// applies when the argument is genuinely last.
//
// An arrow with any other expression body (`(x) => x.id`) is deliberately
// excluded. It carries no internal break point, so the hugging shape would pin
// the whole call to one line even when it overflows printWidth. The normal list
// shape can instead explode that argument onto its own line.
func shouldHugLastArgument(args []*shimast.Node) bool {
  if len(args) == 0 {
    return false
  }
  last := args[len(args)-1]
  if last == nil || !couldExpandArg(last, false) {
    return false
  }
  // Prettier's shouldGroupLastArg declines only when the penultimate argument
  // is the SAME node kind as the last: two objects or two arrays compete for
  // the break, so `new Sash(x, { … }, { … })` and `bar({ … }, { … })` explode.
  // A different-kind penultimate (an arrow before an object, `@OneToMany(() =>
  // P, (p) => p.c, { … })`, or a plain `foo(a, b, { … })`) still hugs.
  if len(args) >= 2 {
    if pen := args[len(args)-2]; pen != nil && stripParens(pen).Kind == last.Kind {
      return false
    }
    // Prettier's shouldExpandLastArg also declines a CONCISELY-PRINTED numeric
    // array as the last of two-plus arguments: it fills on its own line, so
    // `drawPolygon(ctx, [1, 2, 3, …])` explodes rather than hugging.
    if last.Kind == shimast.KindArrayLiteralExpression {
      if arr := last.AsArrayLiteralExpression(); arr != nil && arr.Elements != nil &&
        isConciselyPrintedArray(arr.Elements.Nodes) {
        return false
      }
    }
  }
  return true
}

// couldExpandArg ports Prettier's predicate of the same name (call-arguments.js):
// whether an argument has a layout that opens on the line of the call. Objects,
// arrays and functions expand inside their brackets, and an arrow with a
// call/conditional/JSX body can break after `=>`. Any other concise arrow
// (`(x) => x.id`) has no break point, so an overflowing call explodes its list.
//
// inChain is set for the body of another arrow (`(a) => (b) => { … }`). There an
// expression body is no reason to hug. Prettier still hugs a JSX body, which
// this printer cannot keep beside the last `=>`, so it is left out.
func couldExpandArg(arg *shimast.Node, inChain bool) bool {
  switch arg.Kind {
  case shimast.KindFunctionExpression:
    return true
  case shimast.KindObjectLiteralExpression:
    // An empty `{}` does not expand, so `foo(a, b, {})` explodes the list. The
    // same holds for an empty array.
    obj := arg.AsObjectLiteralExpression()
    return obj != nil && obj.Properties != nil && len(obj.Properties.Nodes) > 0
  case shimast.KindArrayLiteralExpression:
    arr := arg.AsArrayLiteralExpression()
    return arr != nil && arr.Elements != nil && len(arr.Elements.Nodes) > 0
  case shimast.KindAsExpression, shimast.KindSatisfiesExpression, shimast.KindTypeAssertionExpression:
    inner := arg.Expression()
    return inner != nil && !isJSDocCast(arg) && couldExpandArg(stripParens(inner), false)
  case shimast.KindArrowFunction:
    arrow := arg.AsArrowFunction()
    // The parentheses of `(x) => ({ … })` are no node of Prettier's tree.
    body := stripParens(arrow.Body)
    // A return type that names another type may itself be long. Prettier hugs
    // behind one only for a block that holds statements. A keyword, union, array
    // or literal type does not count.
    if arrow.Type != nil && arrow.Type.Kind == shimast.KindTypeReference && !isNonEmptyBlock(body) {
      return false
    }
    switch body.Kind {
    case shimast.KindBlock,
      shimast.KindObjectLiteralExpression,
      shimast.KindArrayLiteralExpression:
      return true
    case shimast.KindArrowFunction:
      return couldExpandArg(body, true)
    }
    return !inChain && arrowBodyBreaksAfterArrow(body)
  }
  return false
}

// isNonEmptyBlock reports whether node is a block with a statement other than
// `;`. A block that holds only a comment is printed as it is written, so its
// answer never matters.
func isNonEmptyBlock(node *shimast.Node) bool {
  if node.Kind != shimast.KindBlock {
    return false
  }
  block := node.AsBlock()
  return block != nil && block.Statements != nil && slices.ContainsFunc(block.Statements.Nodes, func(statement *shimast.Node) bool {
    return statement != nil && statement.Kind != shimast.KindEmptyStatement
  })
}

// shouldHugFirstArgument reports whether a call's argument list takes
// Prettier's "first-argument hugging" shape: exactly two arguments where
// the first is a block-bodied callback and the second is a short, simple
// value. `foo(() => { … }, target)` keeps the callback attached to the
// open paren and flows `, target)` after its closing brace, instead of
// exploding both arguments onto their own lines.
//
// Mirrors Prettier's shouldExpandFirstArg: it declines when the second
// argument is itself a function, arrow, conditional, or any expandable
// shape, so `both(() => {}, () => {})` falls through to the exploded
// list rather than hugging. A hook with its dependencies was printed before
// (see isReactHookDepsCall).
func shouldHugFirstArgument(ctx *PrintContext, args []*shimast.Node) bool {
  if len(args) != 2 {
    return false
  }
  // An expression-bodied arrow carries no internal break point to hug.
  first, second := args[0], args[1]
  return isBlockBodiedCallback(first) &&
    isHopefullyShortArg(ctx, second) && !couldExpandArg(stripParens(second), false)
}

// isHopefullyShortArg ports Prettier's isHopefullyShortCallArgument: whether an
// argument may follow a hugged callback on its closing line. The layout measures
// only the first line of a hugged call, so nothing else keeps the closing line
// short, and Prettier accepts that it overflows.
func isHopefullyShortArg(ctx *PrintContext, node *shimast.Node) bool {
  node = stripParens(node)
  switch node.Kind {
  case shimast.KindAsExpression, shimast.KindSatisfiesExpression:
    // `reduce(fn, [] as T[])`. Depth 1 leaves no room for a nested argument, so
    // `makeInit(x) as T[]` is not short.
    return isSimpleCastType(node.Type()) && isSimpleCallArg(ctx, node.Expression(), 1)
  case shimast.KindCallExpression, shimast.KindNewExpression:
    if len(node.Arguments()) > 1 {
      return false
    }
  case shimast.KindBinaryExpression:
    // `setTimeout(fn, 1000 - elapsed)`. An operand that is a binary expression
    // itself is not simple, so `60 * 60 * 1000` explodes the list.
    bin := node.AsBinaryExpression()
    return bin != nil && bin.OperatorToken != nil &&
      bin.OperatorToken.Kind != shimast.KindCommaToken && !isAssignmentOperator(bin.OperatorToken.Kind) &&
      isSimpleCallArg(ctx, bin.Left, 1) && isSimpleCallArg(ctx, bin.Right, 1)
  case shimast.KindRegularExpressionLiteral:
    return true
  }
  return isSimpleCallArg(ctx, node, 2)
}

// isSimpleCallArg ports Prettier's isSimpleCallArgument (utilities/index.js), a
// structural check that is bounded by depth. A name or a literal is simple. A
// member access, `!`, sign or increment is as simple as its parts. A template,
// object, array, call or `new` is simple when what it holds is simple one level
// deeper, and a call holds at most depth arguments. At depth 0 nothing is
// simple, which rejects a nested call like `makeInit(deep(arg))`.
func isSimpleCallArg(ctx *PrintContext, node *shimast.Node, depth int) bool {
  if node == nil || depth <= 0 {
    return false
  }
  everyChild := func(children []*shimast.Node) bool {
    return !slices.ContainsFunc(children, func(child *shimast.Node) bool {
      return !isSimpleCallArg(ctx, child, depth-1)
    })
  }
  switch node.Kind {
  case shimast.KindIdentifier,
    shimast.KindPrivateIdentifier,
    shimast.KindStringLiteral,
    shimast.KindNumericLiteral,
    shimast.KindBigIntLiteral,
    shimast.KindTrueKeyword,
    shimast.KindFalseKeyword,
    shimast.KindNullKeyword,
    shimast.KindThisKeyword,
    shimast.KindSuperKeyword,
    // The hole of an array.
    shimast.KindOmittedExpression:
    return true
  case shimast.KindRegularExpressionLiteral:
    text := node.Text()
    return displayWidth(text[1:max(1, strings.LastIndexByte(text, '/'))]) <= 5
  case shimast.KindNoSubstitutionTemplateLiteral:
    return !nodeSpansMultipleLines(ctx, node)
  case shimast.KindTemplateExpression:
    template := node.AsTemplateExpression()
    if nodeSpansMultipleLines(ctx, template.Head) {
      return false
    }
    return !slices.ContainsFunc(template.TemplateSpans.Nodes, func(node *shimast.Node) bool {
      span := node.AsTemplateSpan()
      return nodeSpansMultipleLines(ctx, span.Literal) || !isSimpleCallArg(ctx, span.Expression, depth-1)
    })
  case shimast.KindParenthesizedExpression, shimast.KindNonNullExpression:
    return isSimpleCallArg(ctx, node.Expression(), depth)
  case shimast.KindPrefixUnaryExpression:
    return isSimpleCallArg(ctx, node.AsPrefixUnaryExpression().Operand, depth)
  case shimast.KindPostfixUnaryExpression:
    return isSimpleCallArg(ctx, node.AsPostfixUnaryExpression().Operand, depth)
  case shimast.KindPropertyAccessExpression:
    return isSimpleCallArg(ctx, node.Expression(), depth)
  case shimast.KindElementAccessExpression:
    return isSimpleCallArg(ctx, node.Expression(), depth) &&
      isSimpleCallArg(ctx, node.AsElementAccessExpression().ArgumentExpression, depth)
  case shimast.KindArrayLiteralExpression:
    return everyChild(node.Elements())
  case shimast.KindObjectLiteralExpression:
    return !slices.ContainsFunc(node.Properties(), func(member *shimast.Node) bool {
      switch member.Kind {
      case shimast.KindShorthandPropertyAssignment:
        return false
      case shimast.KindPropertyAssignment:
        return member.Name().Kind == shimast.KindComputedPropertyName ||
          !isSimpleCallArg(ctx, member.Initializer(), depth-1)
      }
      return true
    })
  case shimast.KindCallExpression, shimast.KindNewExpression:
    callee, args := node.Expression(), node.Arguments()
    return (callee.Kind == shimast.KindImportKeyword || isSimpleCallArg(ctx, callee, depth)) &&
      len(args) <= depth && everyChild(args)
  }
  return false
}

// isSimpleCastType ports the type half of Prettier's isHopefullyShortCallArgument
// cast branch: unwrap an array type up to two levels (`T[]`, `T[][]` -> `T`) and
// a single-type-argument reference (`Ref<X>` -> `X`), then require a SIMPLE type
// (isSimpleTypeNode). A reference still carrying type arguments after the unwrap
// (`Foo<A, B>`, `Array<Array<string>>`), or a union / intersection / function /
// tuple / object type, is not simple, so the cast declines the first-argument
// hug and the list explodes, matching Prettier.
func isSimpleCastType(typeNode *shimast.Node) bool {
  node := typeNode
  for i := 0; i < 2 && node.Kind == shimast.KindArrayType; i++ {
    node = node.AsArrayTypeNode().ElementType
  }
  if node.Kind == shimast.KindTypeReference {
    if arguments := node.AsTypeReferenceNode().TypeArguments; arguments != nil && len(arguments.Nodes) == 1 {
      node = arguments.Nodes[0]
    }
  }
  return isSimpleTypeNode(node)
}

// isSimpleTypeNode mirrors Prettier's isSimpleType: a keyword/primitive type, a
// literal type, `this`, or a bare type reference with NO type arguments.
func isSimpleTypeNode(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindStringKeyword, shimast.KindNumberKeyword, shimast.KindBooleanKeyword,
    shimast.KindAnyKeyword, shimast.KindUnknownKeyword, shimast.KindVoidKeyword,
    shimast.KindNeverKeyword, shimast.KindUndefinedKeyword, shimast.KindNullKeyword,
    shimast.KindObjectKeyword, shimast.KindSymbolKeyword, shimast.KindBigIntKeyword,
    shimast.KindThisType, shimast.KindLiteralType, shimast.KindTemplateLiteralType:
    return true
  case shimast.KindTypeReference:
    arguments := node.AsTypeReferenceNode().TypeArguments
    return arguments == nil || len(arguments.Nodes) == 0
  }
  return false
}

// forceBreakFirstGroup returns `doc` with the first Group found in a
// left-to-right walk of its subtree forced broken, and reports whether
// one was found. printListHuggingLast uses it to commit a hugged
// argument — an object or array literal, possibly nested inside an
// arrow body (`(x) => ({ … })`) — to its multi-line shape. The caller
// guards the walk with flatten: it is only run on an item that has no
// hard line breaks of its own, so the first Group reached is the
// hugged literal itself, never an unrelated Group inside a block body.
func forceBreakFirstGroup(doc Doc) (Doc, bool) {
  switch doc.Kind {
  case docGroup:
    doc.Break = true
    return doc, true
  case docConcat, docIndent, docAlign:
    children := make([]Doc, len(doc.Children))
    copy(children, doc.Children)
    for i, child := range children {
      broken, done := forceBreakFirstGroup(child)
      if done {
        children[i] = broken
        doc.Children = children
        return doc, true
      }
    }
  }
  return doc, false
}

// Type-argument byte-range helpers. The shim's NodeList.End() points
// past the last argument; the surrounding `<` and `>` are not part of
// the list's range, so we have to scan around it. Call and new
// expressions share these — only the field holding the list differs.

// typeArgsStart returns the byte offset of the `<` that opens a
// type-argument list. Returns -1 when absent.
func typeArgsStart(src string, list *shimast.NodeList) int {
  if list == nil || len(list.Nodes) == 0 || list.Nodes[0] == nil {
    return -1
  }
  // `<` is the byte immediately before the first type argument
  // (modulo whitespace).
  for i := list.Nodes[0].Pos() - 1; i >= 0; i-- {
    if src[i] == '<' {
      return i
    }
  }
  return -1
}

// typeArgsEnd returns the byte offset one past the closing `>` of a
// type-argument list. Returns -1 when the list is absent.
func typeArgsEnd(src string, list *shimast.NodeList) int {
  if list == nil {
    return -1
  }
  end := list.End()
  for i := end; i < len(src); i++ {
    if src[i] == '>' {
      return i + 1
    }
  }
  return end
}
