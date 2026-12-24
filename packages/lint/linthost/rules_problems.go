// Bulk implementation of ESLint's "Possible Problems" category.
//
// The rules read the syntax tree alone. A rule that names a global asks the
// scopes of the file for it. None follows the flow of control or asks a type.
package linthost

import (
  "maps"
  "slices"
  "strconv"
  "strings"
  "unicode"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// noDupeElseIf rejects an else-if branch when earlier conditions in the
// same chain already cover every path that can make its condition true.
type noDupeElseIf struct{}

func (noDupeElseIf) Name() string           { return "no-dupe-else-if" }
func (noDupeElseIf) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindIfStatement} }
func (noDupeElseIf) Check(ctx *Context, node *shimast.Node) {
  next := node.AsIfStatement().ElseStatement
  if next == nil || next.Kind != shimast.KindIfStatement {
    return
  }
  if parent := node.Parent; parent != nil && parent.Kind == shimast.KindIfStatement && parent.AsIfStatement().ElseStatement == node {
    return // The head of the chain judges it.
  }
  chain := elseIfChain{file: ctx.File, texts: map[string]int{}, pairs: map[[3]int]int{}, earlier: map[int][][]int{}}
  for branch := node; branch != nil && branch.Kind == shimast.KindIfStatement; {
    statement := branch.AsIfStatement()
    test := chain.conjunctions(statement.Expression)
    if chain.covers(test) || slices.ContainsFunc(chain.required(statement.Expression), chain.covers) {
      ctx.Report(statement.Expression, "This branch can never execute. Its condition is a duplicate or covered by previous conditions in the if-else-if chain.")
    }
    chain.add(test)
    branch = statement.ElseStatement
  }
}

// elseIfChain holds the conditions of the branches read so far. Every expression
// has a number that it shares with its equals, so a branch looks its operands up
// instead of comparing them with those of each earlier branch (#2970).
type elseIfChain struct {
  file  *shimast.SourceFile
  texts map[string]int
  // pairs numbers a logical expression by its operator and its operands, the
  // smaller one first. Their order does not change what a condition is.
  pairs map[[3]int]int
  count int
  // earlier holds each conjunction of an earlier branch under its largest
  // number, which is the operand the chain met last and so the rarest one.
  earlier map[int][][]int
}

// number returns the number of an expression.
func (c *elseIfChain) number(node *shimast.Node) int {
  node = stripParens(node)
  if operator := noDupeElseIfLogicalOperator(node); operator != shimast.KindUnknown {
    expression := node.AsBinaryExpression()
    left, right := c.number(expression.Left), c.number(expression.Right)
    key := [3]int{int(operator), min(left, right), max(left, right)}
    if known, ok := c.pairs[key]; ok {
      return known
    }
    c.count++
    c.pairs[key] = c.count
    return c.count
  }
  // A missing expression has no text and equals no other.
  text := ""
  if node != nil {
    text = tokenKey(c.file, node)
  }
  if known, ok := c.texts[text]; ok && text != "" {
    return known
  }
  c.count++
  c.texts[text] = c.count
  return c.count
}

// conjunctions returns the operands of a condition's `||`, each as the sorted
// numbers of its `&&` operands. One of them holds where the condition does.
func (c *elseIfChain) conjunctions(node *shimast.Node) [][]int {
  var all [][]int
  noDupeElseIfOperands(node, shimast.KindBarBarToken, func(operand *shimast.Node) {
    var conjunction []int
    noDupeElseIfOperands(operand, shimast.KindAmpersandAmpersandToken, func(operand *shimast.Node) {
      conjunction = append(conjunction, c.number(operand))
    })
    slices.Sort(conjunction)
    all = append(all, slices.Compact(conjunction))
  })
  return all
}

// required returns the conjunctions of each operand of a condition's `&&`. The
// branch needs every operand, so one that cannot hold there is enough.
func (c *elseIfChain) required(node *shimast.Node) [][][]int {
  if noDupeElseIfLogicalOperator(node) != shimast.KindAmpersandAmpersandToken {
    return nil
  }
  var operands [][][]int
  noDupeElseIfOperands(node, shimast.KindAmpersandAmpersandToken, func(operand *shimast.Node) {
    operands = append(operands, c.conjunctions(operand))
  })
  return operands
}

// covers reports whether an earlier branch takes every case of a condition: each
// of its conjunctions holds all operands of an earlier one.
func (c *elseIfChain) covers(condition [][]int) bool {
  for _, conjunction := range condition {
    if !slices.ContainsFunc(conjunction, func(number int) bool {
      return slices.ContainsFunc(c.earlier[number], func(earlier []int) bool {
        return isSortedSubset(earlier, conjunction)
      })
    }) {
      return false
    }
  }
  return true
}

func (c *elseIfChain) add(condition [][]int) {
  for _, conjunction := range condition {
    last := conjunction[len(conjunction)-1]
    c.earlier[last] = append(c.earlier[last], conjunction)
  }
}

// isSortedSubset reports whether set holds every number of subset. Both ascend.
func isSortedSubset(subset, set []int) bool {
  for _, number := range subset {
    at, found := slices.BinarySearch(set, number)
    if !found {
      return false
    }
    set = set[at+1:]
  }
  return true
}

func noDupeElseIfLogicalOperator(node *shimast.Node) shimast.Kind {
  node = stripParens(node)
  if node == nil || node.Kind != shimast.KindBinaryExpression {
    return shimast.KindUnknown
  }
  expression := node.AsBinaryExpression()
  if expression == nil || expression.OperatorToken == nil {
    return shimast.KindUnknown
  }
  switch expression.OperatorToken.Kind {
  case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken:
    return expression.OperatorToken.Kind
  default:
    return shimast.KindUnknown
  }
}

// noDupeElseIfOperands visits the operands of a chain of one logical operator in
// their order, or node itself when it is no such chain.
func noDupeElseIfOperands(node *shimast.Node, operator shimast.Kind, visit func(*shimast.Node)) {
  node = stripParens(node)
  if noDupeElseIfLogicalOperator(node) != operator {
    visit(node)
    return
  }
  expression := node.AsBinaryExpression()
  noDupeElseIfOperands(expression.Left, operator, visit)
  noDupeElseIfOperands(expression.Right, operator, visit)
}

// equalTokens reports whether two nodes are written with the same tokens, with
// any trivia between them.
func equalTokens(file *shimast.SourceFile, left, right *shimast.Node) bool {
  leftText := nodeText(file, left)
  rightText := nodeText(file, right)
  if leftText == "" || rightText == "" {
    return false
  }
  if leftText == rightText {
    return true
  }
  // The scanner alone reads the text after a substitution and the body of a
  // regular expression as code, so `//` there would hide a difference.
  if holdsRawText(left) || holdsRawText(right) {
    return false
  }

  leftScanner := shimscanner.NewScanner()
  leftScanner.SetText(leftText)
  leftScanner.SetSkipTrivia(true)
  rightScanner := shimscanner.NewScanner()
  rightScanner.SetText(rightText)
  rightScanner.SetSkipTrivia(true)

  for {
    leftKind := leftScanner.Scan()
    rightKind := rightScanner.Scan()
    if leftKind != rightKind || leftScanner.TokenText() != rightScanner.TokenText() {
      return false
    }
    if leftKind == shimast.KindEndOfFile {
      return true
    }
  }
}

func holdsRawText(node *shimast.Node) bool {
  return containsNode(node, func(child *shimast.Node) bool {
    switch child.Kind {
    case shimast.KindRegularExpressionLiteral, shimast.KindTemplateExpression, shimast.KindJsxText:
      return true
    }
    return false
  })
}

// noExAssign: `try { } catch (e) { e = 1; }` — reassigning the catch
// binding silently throws away the error. Every name of a destructured
// parameter and every form of write counts, and a nested declaration of the
// same name hides the parameter.
type noExAssign struct{}

func (noExAssign) Name() string           { return "no-ex-assign" }
func (noExAssign) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindCatchClause} }
func (noExAssign) Check(ctx *Context, node *shimast.Node) {
  clause := node.AsCatchClause()
  if clause == nil || clause.VariableDeclaration == nil || clause.Block == nil {
    return
  }
  binding := clause.VariableDeclaration.AsVariableDeclaration()
  if binding == nil {
    return
  }
  names := map[string]bool{}
  noExAssignPatternNames(binding.Name(), names)
  // A default inside a pattern is met through the pattern and by itself.
  reported := map[*shimast.Node]bool{}
  noExAssignWrites(clause.Block, names, func(target *shimast.Node) {
    if !reported[target] {
      reported[target] = true
      ctx.Report(target, "Do not assign to the exception parameter.")
    }
  })
}

// noExAssignWrites reports every write below root to one of names that root and
// the scopes under it do not declare again.
func noExAssignWrites(root *shimast.Node, names map[string]bool, report func(*shimast.Node)) {
  hidden := map[string]bool{}
  noExAssignDeclaredNames(root, hidden)
  visible := names
  for name := range hidden {
    if visible[name] {
      visible = maps.Clone(visible)
      delete(visible, name)
    }
  }
  if len(visible) == 0 {
    return
  }
  for _, target := range writeTargetIdentifiers(root) {
    if visible[identifierText(target)] {
      report(target)
    }
  }
  root.ForEachChild(func(child *shimast.Node) bool {
    noExAssignWrites(child, visible, report)
    return false
  })
}

// noExAssignDeclaredNames adds the names node declares for itself. A `var` in a
// plain block of the clause writes the parameter instead of hiding it.
func noExAssignDeclaredNames(node *shimast.Node, names map[string]bool) {
  addList := func(list *shimast.Node) {
    if list != nil && list.Kind == shimast.KindVariableDeclarationList && !shimast.IsVar(list) {
      for _, declaration := range list.AsVariableDeclarationList().Declarations.Nodes {
        noExAssignPatternNames(declaration.Name(), names)
      }
    }
  }
  addStatements := func(statements *shimast.NodeList) {
    if statements == nil {
      return
    }
    for _, statement := range statements.Nodes {
      switch statement.Kind {
      case shimast.KindVariableStatement:
        addList(statement.AsVariableStatement().DeclarationList)
      case shimast.KindFunctionDeclaration, shimast.KindClassDeclaration:
        noExAssignPatternNames(statement.Name(), names)
      }
    }
  }
  switch node.Kind {
  case shimast.KindBlock:
    addStatements(node.AsBlock().Statements)
  case shimast.KindCaseBlock:
    if clauses := node.AsCaseBlock().Clauses; clauses != nil {
      for _, clause := range clauses.Nodes {
        addStatements(clause.StatementList())
      }
    }
  case shimast.KindForStatement:
    addList(node.AsForStatement().Initializer)
  case shimast.KindForInStatement, shimast.KindForOfStatement:
    addList(node.AsForInOrOfStatement().Initializer)
  case shimast.KindCatchClause:
    if declaration := node.AsCatchClause().VariableDeclaration; declaration != nil {
      noExAssignPatternNames(declaration.Name(), names)
    }
  default:
    if !isFunctionLikeKind(node) {
      return
    }
    if node.Kind == shimast.KindFunctionExpression {
      noExAssignPatternNames(node.Name(), names)
    }
    for _, parameter := range node.Parameters() {
      noExAssignPatternNames(parameter.Name(), names)
    }
    if body := node.Body(); body != nil {
      collectHoistedVarsInto(body, func(name string, _ *shimast.Node) { names[name] = true })
    }
  }
}

// noExAssignPatternNames adds every name a binding name or pattern declares.
func noExAssignPatternNames(name *shimast.Node, names map[string]bool) {
  if name == nil {
    return
  }
  if text := identifierText(name); text != "" {
    names[text] = true
    return
  }
  name.ForEachChild(func(element *shimast.Node) bool {
    if element.Kind == shimast.KindBindingElement {
      noExAssignPatternNames(element.Name(), names)
    }
    return false
  })
}

// noEmptyCharacterClass: `/[]/` matches nothing.
type noEmptyCharacterClass struct{}

func (noEmptyCharacterClass) Name() string { return "no-empty-character-class" }
func (noEmptyCharacterClass) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindRegularExpressionLiteral}
}
func (noEmptyCharacterClass) Check(ctx *Context, node *shimast.Node) {
  parts, ok := parseRegexpLiteralParts(ctx, node)
  if ok && regexpHasEmptyCharacterClass(parts) {
    ctx.Report(node, "Empty class.")
  }
}

// noMisleadingCharacterClass reports a character class that spells one visible
// character with several code points, as `/[👍]/` without the `u` flag, `/[é]/`
// with a combining accent, or a joined emoji. The class matches each part alone.
//
// A class that uses the set notation of the `v` flag is not read. An expression
// has one finding for each kind of character, wherever it stands in it.
// https://eslint.org/docs/latest/rules/no-misleading-character-class
type noMisleadingCharacterClass struct{}

func (noMisleadingCharacterClass) Name() string { return "no-misleading-character-class" }
func (noMisleadingCharacterClass) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindRegularExpressionLiteral, shimast.KindCallExpression, shimast.KindNewExpression}
}
func (noMisleadingCharacterClass) Check(ctx *Context, node *shimast.Node) {
  if node.Kind != shimast.KindRegularExpressionLiteral {
    arguments := globalRegExpArguments(ctx, node)
    if len(arguments) == 0 {
      return
    }
    pattern, flags := stripParens(arguments[0]), ""
    if len(arguments) > 1 {
      written := stripParens(arguments[1])
      if !isStringLikeLiteral(written) {
        return
      }
      flags = stringLiteralText(written)
    }
    text := ""
    switch {
    case isStringLikeLiteral(pattern):
      text = stringLiteralText(pattern)
    case pattern.Kind == shimast.KindRegularExpressionLiteral && len(arguments) > 1:
      // The flags of the call replace those of the literal.
      parts, ok := parseRegexpLiteralParts(ctx, pattern)
      if !ok {
        return
      }
      text = parts.pattern
    }
    if !mayMisleadInClass(text) {
      return
    }
    if tree, err := regexParsePattern(text, flags, false); err == nil {
      reportMisleadingClasses(ctx, pattern, tree)
    }
    return
  }
  parts, ok := parseRegexpLiteralParts(ctx, node)
  if !ok || !mayMisleadInClass(parts.pattern) {
    return
  }
  if argument, call := outsideWrappers(node); call != nil && (call.Kind == shimast.KindCallExpression || call.Kind == shimast.KindNewExpression) {
    if arguments := globalRegExpArguments(ctx, call); len(arguments) > 1 && arguments[0] == argument {
      return // Judged with the call's own flags.
    }
  }
  if tree := parts.tree(); tree != nil {
    reportMisleadingClasses(ctx, node, tree)
  }
}

// mayMisleadInClass reports whether a pattern has a class and a character
// outside ASCII, written out or as `\u`. Any other pattern needs no tree.
func mayMisleadInClass(pattern string) bool {
  return strings.IndexByte(pattern, '[') >= 0 &&
    (strings.Contains(pattern, `\u`) || strings.ContainsFunc(pattern, func(r rune) bool { return r >= 0x80 }))
}

// misleadingClassMessages names each kind misleadingSequence finds.
var misleadingClassMessages = [...]string{
  "Unexpected surrogate pair in character class. Use the 'u' flag.",
  "Unexpected surrogate pair in character class.",
  "Unexpected combined character in character class.",
  "Unexpected modified Emoji in character class.",
  "Unexpected national flag in character class.",
  "Unexpected joined character sequence in character class.",
}

func reportMisleadingClasses(ctx *Context, node *shimast.Node, tree *regexRegExpNode) {
  var found [len(misleadingClassMessages)]bool
  unicodeMode := strings.ContainsAny(tree.Flags, "uv")
  regexWalk(tree, func(node regexNode, _ *regexSlot) {
    class, ok := node.(*regexClassNode)
    if !ok {
      return
    }
    // The ends of a range stand beside other characters, not beside each other.
    var sequence []int
    judge := func() {
      misleadingSequence(sequence, unicodeMode, &found)
      sequence = nil
    }
    push := func(character *regexCharNode) {
      if character.CodePointState == regexFieldValue {
        sequence = append(sequence, character.CodePoint)
      } else {
        judge() // A class such as `\d`.
      }
    }
    for _, expression := range class.Expressions {
      switch member := expression.(type) {
      case *regexCharNode:
        push(member)
      case *regexClassRangeNode:
        push(member.From)
        judge()
        push(member.To)
      default:
        judge()
      }
    }
    judge()
  })
  for kind, message := range misleadingClassMessages {
    if found[kind] {
      ctx.Report(node, message)
    }
  }
}

// misleadingSequence marks in found what neighboring characters of a class form.
// Without Unicode mode the engine reads a character beyond U+FFFF as two halves,
// so only its surrogates count and it modifies nothing.
func misleadingSequence(sequence []int, unicodeMode bool, found *[len(misleadingClassMessages)]bool) {
  between := func(character, first, last int) bool { return first <= character && character <= last }
  combines := func(character int) bool { return unicode.Is(unicode.M, rune(character)) }
  const joiner = 0x200D
  for i, character := range sequence {
    if !unicodeMode && character > 0xFFFF {
      found[0] = true
    }
    if i == 0 {
      continue
    }
    previous := sequence[i-1]
    if between(previous, 0xD800, 0xDBFF) && between(character, 0xDC00, 0xDFFF) {
      if unicodeMode {
        found[1] = true // One of them is written as `\u{…}`.
      } else {
        found[0] = true
      }
    }
    if combines(character) && !combines(previous) {
      found[2] = true
    }
    if unicodeMode {
      found[3] = found[3] || between(character, 0x1F3FB, 0x1F3FF) && !between(previous, 0x1F3FB, 0x1F3FF)
      found[4] = found[4] || between(character, 0x1F1E6, 0x1F1FF) && between(previous, 0x1F1E6, 0x1F1FF)
    }
    if character == joiner && previous != joiner && i+1 < len(sequence) && sequence[i+1] != joiner {
      found[5] = true
    }
  }
}

// regexHasSurrogatePair reports whether the regex source text src contains
// a non-BMP character (code point >= U+10000) inside a character class
// without the `u` or `v` flag. Such characters are stored as surrogate pairs in
// the source and the class will only match one half of the pair.
func regexHasSurrogatePair(src string) bool {
  end := strings.LastIndex(src, "/")
  if end < 0 || strings.ContainsAny(src[end+1:], "uv") {
    return false
  }
  inClass, escaped := false, false
  for _, r := range src[:end] {
    if inClass && r >= 0x10000 {
      return true
    }
    if escaped {
      escaped = false
      continue
    }
    switch r {
    case '\\':
      escaped = true
    case '[':
      inClass = true
    case ']':
      inClass = false
    }
  }
  return false
}

// noLossOfPrecision: a Number literal whose requested significant digits
// change during IEEE-754 conversion. We read the source form instead of the
// parser's normalized .Text, which has already lost spelling and precision.
type noLossOfPrecision struct{}

func (noLossOfPrecision) Name() string           { return "no-loss-of-precision" }
func (noLossOfPrecision) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindNumericLiteral} }
func (noLossOfPrecision) Check(ctx *Context, node *shimast.Node) {
  source := strings.TrimSpace(nodeText(ctx.File, node))
  if source == "" {
    return
  }
  if numericLiteralLosesPrecision(source) {
    ctx.Report(node, "This number literal will lose precision at runtime.")
  }
}

// noPrototypeBuiltins: `obj.hasOwnProperty(x)` — should be
// `Object.prototype.hasOwnProperty.call(obj, x)` or `Object.hasOwn`.
type noPrototypeBuiltins struct{}

func (noPrototypeBuiltins) Name() string           { return "no-prototype-builtins" }
func (noPrototypeBuiltins) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindCallExpression} }
func (noPrototypeBuiltins) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil {
    return
  }
  callee := stripParens(call.Expression)
  if callee == nil {
    return
  }
  member, ok := referenceMemberParts(callee)
  if !ok || member.private || member.staticKey == nil {
    return
  }
  switch method := *member.staticKey; method {
  case "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable":
    ctx.Report(node, "Do not access Object.prototype method '"+method+"' from target object.")
  }
}

// noAsyncPromiseExecutor: `new Promise(async (resolve) => {...})`.
type noAsyncPromiseExecutor struct{}

func (noAsyncPromiseExecutor) Name() string { return "no-async-promise-executor" }
func (noAsyncPromiseExecutor) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNewExpression}
}
func (noAsyncPromiseExecutor) Check(ctx *Context, node *shimast.Node) {
  ne := node.AsNewExpression()
  if ne == nil || ne.Arguments == nil || len(ne.Arguments.Nodes) == 0 {
    return
  }
  executor := stripParens(ne.Arguments.Nodes[0])
  if executor == nil {
    return
  }
  if !isFunctionLikeKind(executor) {
    return
  }
  if hasAsyncModifier(executor) && readsGlobal(ctx, ne.Expression, "Promise") != "" {
    ctx.Report(executor, "Promise executor functions should not be async.")
  }
}

// noControlRegex: `/\x00/` — control characters in regex are usually
// the result of accidentally typing the escape rather than the printable
// counterpart.
type noControlRegex struct{}

func (noControlRegex) Name() string { return "no-control-regex" }
func (noControlRegex) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindRegularExpressionLiteral,
    shimast.KindCallExpression,
    shimast.KindNewExpression,
  }
}
func (noControlRegex) Check(ctx *Context, node *shimast.Node) {
  var pattern, flags string
  if node.Kind == shimast.KindRegularExpressionLiteral {
    parts, ok := parseRegexpLiteralParts(ctx, node)
    if !ok {
      return
    }
    pattern, flags = parts.pattern, parts.flags
  } else {
    arguments := globalRegExpArguments(ctx, node)
    if len(arguments) == 0 {
      return
    }
    // A regular expression literal in this place answers for itself.
    node = stripParens(arguments[0])
    pattern = stringLiteralText(node)
    if len(arguments) > 1 {
      flags = stringLiteralText(stripParens(arguments[1]))
    }
  }
  if regexContainsControl(pattern, flags) {
    ctx.Report(node, "Unexpected control character(s) in regular expression.")
  }
}

// regexContainsControl reports whether pattern contains a literal control
// character (U+0000–U+001F) or a \xNN, \uNNNN or, in Unicode mode, \u{N} escape
// of one. A tab written as \t is wanted; a raw one is not. An escape without its
// digits spells the letter, and a backslash before a raw character hides it.
func regexContainsControl(pattern, flags string) bool {
  unicodeMode := strings.ContainsAny(flags, "uv")
  isControl := func(digits string) bool {
    value, err := strconv.ParseUint(digits, 16, 32)
    return err == nil && value < 0x20
  }
  for i := 0; i < len(pattern); i++ {
    c := pattern[i]
    if c == '\\' && i+1 < len(pattern) {
      rest := pattern[i+2:]
      switch pattern[i+1] {
      case 'x':
        if len(rest) >= 2 && isControl(rest[:2]) {
          return true
        }
      case 'u':
        if len(rest) >= 4 && isControl(rest[:4]) {
          return true
        }
        if digits, _, closed := strings.Cut(rest, "}"); unicodeMode && closed && digits != "" && digits[0] == '{' && isControl(digits[1:]) {
          return true
        }
      }
      i++
      continue
    }
    if c < 0x20 {
      return true
    }
  }
  return false
}

// hexDigit converts an ASCII hex byte ('0'-'9', 'a'-'f', 'A'-'F') to its
// integer value. Returns -1 for non-hex bytes.
func hexDigit(b byte) int {
  switch {
  case b >= '0' && b <= '9':
    return int(b - '0')
  case b >= 'a' && b <= 'f':
    return int(b-'a') + 10
  case b >= 'A' && b <= 'F':
    return int(b-'A') + 10
  }
  return -1
}

// noIrregularWhitespace: zero-width spaces, NBSP, etc. The TS parser
// accepts them but copy-paste into source is almost always a mistake.
type noIrregularWhitespace struct{}

func (noIrregularWhitespace) Name() string           { return "no-irregular-whitespace" }
func (noIrregularWhitespace) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (noIrregularWhitespace) Check(ctx *Context, node *shimast.Node) {
  if ctx.File == nil {
    return
  }
  text := ctx.File.Text()
  // Irregular whitespace inside a string literal is allowed, as in ESLint's
  // default `skipStrings`. The string spans are collected lazily, only once an
  // irregular character has actually been seen.
  var stringSpans [][2]int
  collected := false
  inString := func(offset int) bool {
    if !collected {
      collected = true
      forEachFileNode(ctx, shimast.KindStringLiteral, func(child *shimast.Node) {
        start, end := tokenRange(ctx.File, child)
        if start >= 0 && end > start {
          stringSpans = append(stringSpans, [2]int{start, end})
        }
      })
    }
    // Offsets and spans both ascend, so a passed span is never asked again.
    for len(stringSpans) != 0 && stringSpans[0][1] <= offset {
      stringSpans = stringSpans[1:]
    }
    return len(stringSpans) != 0 && offset >= stringSpans[0][0]
  }
  for i, r := range text {
    if isIrregularWhitespace(r) && !inString(i) {
      ctx.ReportRange(i, i+len(string(r)), "Irregular whitespace not allowed.")
    }
  }
}

// isIrregularWhitespace reports whether rune r is a non-standard whitespace
// character that the TypeScript parser accepts but is almost certainly a
// copy-paste artifact: vertical tab, form feed, non-breaking space, and the
// various Unicode space and line separator code points.
func isIrregularWhitespace(r rune) bool {
  switch r {
  case '\v', '\f',
    0x0085, 0x00A0, 0x1680, 0x180E,
    0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005,
    0x2006, 0x2007, 0x2008, 0x2009, 0x200A,
    0x200B, 0x202F, 0x205F,
    0x3000,
    0x2028, 0x2029,
    0xFEFF:
    return true
  }
  return false
}

// noObjCalls: `Math()`, `JSON()` — these globals are objects, not
// callables. ESLint catches a small list.
type noObjCalls struct{}

func (noObjCalls) Name() string { return "no-obj-calls" }
func (noObjCalls) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression, shimast.KindNewExpression}
}
func (noObjCalls) Check(ctx *Context, node *shimast.Node) {
  if name := readsGlobal(ctx, node.Expression(), "Math", "JSON", "Reflect", "Atomics", "Intl"); name != "" {
    ctx.Report(node, "'"+name+"' is not a function.")
  }
}

// hasAsyncModifier returns whether a function-like node carries the
// `async` keyword. Used by no-async-promise-executor.
func hasAsyncModifier(node *shimast.Node) bool {
  return hasModifier(node, shimast.KindAsyncKeyword)
}

// hasModifier returns whether a node's modifier list contains a token of
// the given kind. Generic over modifier kinds (async, static, abstract,
// override, public/private/protected, readonly) so individual rules don't
// have to re-implement the loop.
func hasModifier(node *shimast.Node, kind shimast.Kind) bool {
  if node == nil {
    return false
  }
  mods := node.Modifiers()
  if mods == nil {
    return false
  }
  for _, m := range mods.Nodes {
    if m != nil && m.Kind == kind {
      return true
    }
  }
  return false
}

func init() {
  Register(noDupeElseIf{})
  Register(noExAssign{})
  Register(noEmptyCharacterClass{})
  Register(noMisleadingCharacterClass{})
  Register(noLossOfPrecision{})
  Register(noPrototypeBuiltins{})
  Register(noAsyncPromiseExecutor{})
  Register(noControlRegex{})
  Register(noIrregularWhitespace{})
  Register(noObjCalls{})
}
