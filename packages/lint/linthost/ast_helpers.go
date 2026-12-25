package linthost

import (
  "regexp"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
  "github.com/samchon/ttsc/packages/lint/rule/astutil"
)

// nodeText returns the source text under a node with all leading
// trivia stripped — both whitespace AND comments. Used by rules that
// compare textual identity (e.g. `no-self-assign`, `no-self-compare`,
// `operator-assignment`); naively reading `src[node.Pos():node.End()]`
// would include any preceding comment because tsgo's Pos points at
// the start of leading trivia, not the actual token.
func nodeText(file *shimast.SourceFile, node *shimast.Node) string {
  return astutil.NodeText(file, node)
}

// templateRawNewlinePattern is acorn's TemplateElement raw normalization
// (`raw.replace(/\r\n?/g, "\n")` in parseTemplateElement).
var templateRawNewlinePattern = regexp.MustCompile(`\r\n?`)

// normalizeTemplateRaw reproduces the raw value ESLint sees for a template
// quasi: acorn materializes `TemplateElement.value.raw` with CR / CRLF
// collapsed to LF, so upstream rules both match patterns against and rewrite
// from the LF-normalized text. TypeScript's scanner performs the same
// collapse while cooking a template token (ECMA-262 normalizes <CR> and
// <CRLF> to <LF> in template values), so a raw payload sliced straight out of
// a CRLF source file must be normalized before it is compared with, or
// substituted back into, a cooked value.
func normalizeTemplateRaw(raw string) string {
  if strings.IndexByte(raw, '\r') < 0 {
    return raw
  }
  return templateRawNewlinePattern.ReplaceAllString(raw, "\n")
}

// isTaggedTemplateQuasi reports whether `node` is the template argument of a
// TaggedTemplateExpression — the position whose RAW text the tag function
// observes, and therefore the one where escape spelling is meaningful.
// A literal that merely appears somewhere inside a tagged template (e.g.
// within a substitution) or that sits in the tag slot is not the quasi and
// stays checked, mirroring upstream's isTaggedTemplateLiteral.
func isTaggedTemplateQuasi(node *shimast.Node) bool {
  if node == nil || node.Parent == nil || node.Parent.Kind != shimast.KindTaggedTemplateExpression {
    return false
  }
  tagged := node.Parent.AsTaggedTemplateExpression()
  return tagged != nil && tagged.Template == node
}

// keywordStart returns the source offset of a declaration keyword such as
// `var` or `let` at the start of a node after leading trivia.
func keywordStart(file *shimast.SourceFile, node *shimast.Node, keyword string) int {
  return astutil.KeywordStart(file, node, keyword)
}

// findKeyword scans [pos, end) for a keyword token whose lexeme is
// `keyword`. Returns the byte offset of the keyword's first character,
// or -1 if not found. Unlike keywordStart this is unbounded by a node's
// leading-trivia start, so it can locate `module` inside a
// ModuleDeclaration or insert points like the end of `import`.
//
// Matching uses compiler keyword tokens and excludes parser-classified
// literals, comments and Unicode identifier prefixes.
func findKeyword(file *shimast.SourceFile, pos, end int, keyword string) int {
  return astutil.FindKeyword(file, pos, end, keyword)
}

// tokenRange returns the half-open byte range [pos, end) of `node` with
// leading trivia stripped, mirroring what ReportFix would anchor to.
// Returns (-1, -1) when either argument is nil or the computed range is
// out of bounds.
func tokenRange(file *shimast.SourceFile, node *shimast.Node) (int, int) {
  return astutil.TokenRange(file, node)
}

// isTaggedTemplateElement reports whether a template token — a
// `KindNoSubstitutionTemplateLiteral` or one of the
// `KindTemplateHead`/`Middle`/`Tail` elements of a `KindTemplateExpression`
// — belongs to the quasi of a TaggedTemplateExpression. The tag function
// observes the raw text (`String.raw`, `dedent`, `gql`, `css`, …), so rules
// that police escape spelling must leave tagged templates alone; this is
// upstream's `isTaggedTemplateLiteral(node.parent)` guard on its
// `TemplateElement` handlers.
//
// A template that merely appears inside a tagged template — nested in one of
// its substitutions — is not tagged itself and stays checked, so the walk
// stops at the element's own enclosing template instead of searching upward
// for any tag. Template literal *types* can never be tagged and always
// answer false.
func isTaggedTemplateElement(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  template := node
  switch node.Kind {
  case shimast.KindNoSubstitutionTemplateLiteral:
    // The literal is the whole template; the tag, if any, is its parent.
  case shimast.KindTemplateHead:
    template = node.Parent
  case shimast.KindTemplateMiddle, shimast.KindTemplateTail:
    if node.Parent == nil {
      return false
    }
    template = node.Parent.Parent
  default:
    return false
  }
  if template == nil || template.Parent == nil ||
    template.Parent.Kind != shimast.KindTaggedTemplateExpression {
    return false
  }
  tagged := template.Parent.AsTaggedTemplateExpression()
  return tagged != nil && tagged.Template == template
}

// hasCommentBetween reports whether a comment begins anywhere in the source
// range [from, to). Fixers whose TextEdit keeps only part of the replaced
// span use it on the discarded sub-ranges: a comment there would be silently
// deleted by the edit, so the fix must be declined.
//
// The scan alternates SkipTriviaEx (whitespace, with StopAtComments so a
// comment opener is not consumed) with a two-byte opener check that
// distinguishes `//` and `/*` from a bare slash token. Non-trivia token
// bytes are stepped over one at a time, so an opener lookalike inside a
// string literal within the range would over-detect; callers only ever
// decline an autofix on a hit, which is the safe direction.
func hasCommentBetween(src string, from, to int) bool {
  if from < 0 {
    return false
  }
  if to > len(src) {
    to = len(src)
  }
  for pos := from; pos < to; {
    next := shimscanner.SkipTriviaEx(src, pos, &shimscanner.SkipTriviaOptions{StopAtComments: true})
    if next < pos || next >= to {
      return false
    }
    if src[next] == '/' && next+1 < len(src) && (src[next+1] == '/' || src[next+1] == '*') {
      return true
    }
    pos = next + 1
  }
  return false
}

// isIdentifierPart reports whether `ch` can appear inside a JavaScript
// identifier in ASCII-oriented textual rule checks. It does not classify
// Unicode identifier parts; language keyword search uses the compiler scanner.
func isIdentifierPart(ch byte) bool {
  return (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    (ch >= '0' && ch <= '9') ||
    ch == '_' ||
    ch == '$'
}

// identifierText returns the lexical name of an Identifier node, or "" if
// the node isn't an Identifier.
func identifierText(node *shimast.Node) string {
  if node == nil || node.Kind != shimast.KindIdentifier {
    return ""
  }
  id := node.AsIdentifier()
  if id == nil {
    return ""
  }
  return id.Text
}

// stripParens descends through ParenthesizedExpression nodes and returns
// the first non-parenthesized child. ESLint rules typically operate on
// the canonical form.
func stripParens(node *shimast.Node) *shimast.Node {
  for node != nil && node.Kind == shimast.KindParenthesizedExpression {
    next := node.AsParenthesizedExpression()
    if next == nil || next.Expression == nil {
      return node
    }
    node = next.Expression
  }
  return node
}

// yieldsPrimitive reports whether the syntax of an expression alone tells that
// its value is a primitive, so no type is needed to know it is no object.
func yieldsPrimitive(node *shimast.Node) bool {
  node = stripParens(node)
  switch node.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral, shimast.KindTemplateExpression,
    shimast.KindNumericLiteral, shimast.KindBigIntLiteral, shimast.KindTrueKeyword, shimast.KindFalseKeyword,
    shimast.KindNullKeyword, shimast.KindPrefixUnaryExpression, shimast.KindPostfixUnaryExpression,
    shimast.KindTypeOfExpression, shimast.KindVoidExpression, shimast.KindDeleteExpression:
    return true
  case shimast.KindBinaryExpression:
    operator := node.AsBinaryExpression().OperatorToken.Kind
    switch operator {
    case shimast.KindInKeyword, shimast.KindInstanceOfKeyword, shimast.KindPlusToken, shimast.KindMinusToken,
      shimast.KindAsteriskToken, shimast.KindAsteriskAsteriskToken, shimast.KindSlashToken, shimast.KindPercentToken,
      shimast.KindAmpersandToken, shimast.KindBarToken, shimast.KindCaretToken, shimast.KindLessThanLessThanToken,
      shimast.KindGreaterThanGreaterThanToken, shimast.KindGreaterThanGreaterThanGreaterThanToken:
      return true
    }
    return isComparisonOperator(operator)
  }
  return false
}

// sameReferenceExpression reports whether two expressions denote the same
// repeatable runtime reference. Parentheses and TypeScript's type-only
// expression wrappers are transparent; identifiers, primitive literals,
// `this` / `super`, and property or element-access chains are compared
// recursively. Calls and other effectful expressions are deliberately rejected
// even when their source text is identical because evaluating them twice need
// not produce the same value.
//
// Static member keys are normalized to their runtime property key, so `x.y`
// and `x["y"]` compare equal. Optional and non-optional member accesses remain
// distinct because optional chaining changes evaluation semantics.
func sameReferenceExpression(left, right *shimast.Node) bool {
  left = unwrapReferenceExpression(left)
  right = unwrapReferenceExpression(right)
  if left == nil || right == nil {
    return false
  }

  switch left.Kind {
  case shimast.KindIdentifier, shimast.KindPrivateIdentifier:
    return left.Kind == right.Kind && shimast.NodeText(left) == shimast.NodeText(right)
  case shimast.KindThisKeyword, shimast.KindSuperKeyword:
    return left.Kind == right.Kind
  case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
    leftMember, ok := referenceMemberParts(left)
    if !ok {
      return false
    }
    rightMember, ok := referenceMemberParts(right)
    if !ok || leftMember.optional != rightMember.optional ||
      !sameReferenceExpression(leftMember.object, rightMember.object) {
      return false
    }
    if leftMember.staticKey != nil || rightMember.staticKey != nil {
      return leftMember.staticKey != nil && rightMember.staticKey != nil &&
        *leftMember.staticKey == *rightMember.staticKey &&
        leftMember.private == rightMember.private
    }
    return sameReferenceExpression(leftMember.dynamicKey, rightMember.dynamicKey)
  default:
    leftValue, leftKind, leftOK := referencePrimitiveValue(left)
    rightValue, rightKind, rightOK := referencePrimitiveValue(right)
    return leftOK && rightOK && leftKind == rightKind && leftValue == rightValue
  }
}

// unwrapReferenceExpression removes syntax that has no runtime evaluation of
// its own. Keep this list explicit: optional chains, calls, and instantiation
// expressions are not harmless wrappers and must remain visible to callers.
func unwrapReferenceExpression(node *shimast.Node) *shimast.Node {
  for node != nil {
    switch node.Kind {
    case shimast.KindParenthesizedExpression,
      shimast.KindAsExpression,
      shimast.KindSatisfiesExpression,
      shimast.KindNonNullExpression,
      shimast.KindTypeAssertionExpression:
      next := node.Expression()
      if next == nil {
        return node
      }
      node = next
    default:
      return node
    }
  }
  return nil
}

// referenceMember is a member access taken apart.
type referenceMember struct {
  object *shimast.Node
  // staticKey is the key that the syntax alone tells, or nil. That of `x.y` is
  // the text in the tree itself, so nobody may write through it.
  staticKey  *string
  dynamicKey *shimast.Node
  optional   bool
  private    bool
}

// referenceMemberParts takes a property or element access apart, or reports
// false for another node. Rules ask it for nearly every expression of a
// program, so it allocates only for a key known from brackets.
func referenceMemberParts(node *shimast.Node) (referenceMember, bool) {
  switch node.Kind {
  case shimast.KindPropertyAccessExpression:
    access := node.AsPropertyAccessExpression()
    if access == nil || access.Expression == nil || access.Name() == nil {
      return referenceMember{}, false
    }
    member := referenceMember{
      object:   access.Expression,
      optional: access.QuestionDotToken != nil,
    }
    switch name := access.Name(); name.Kind {
    case shimast.KindIdentifier:
      member.staticKey = &name.AsIdentifier().Text
    case shimast.KindPrivateIdentifier:
      member.staticKey = &name.AsPrivateIdentifier().Text
      member.private = true
    default:
      return referenceMember{}, false
    }
    return member, true
  case shimast.KindElementAccessExpression:
    access := node.AsElementAccessExpression()
    if access == nil || access.Expression == nil || access.ArgumentExpression == nil {
      return referenceMember{}, false
    }
    member := referenceMember{
      object:     access.Expression,
      dynamicKey: access.ArgumentExpression,
      optional:   access.QuestionDotToken != nil,
    }
    if text, ok := referenceStaticPropertyKey(access.ArgumentExpression); ok {
      // A pointer to text itself would allocate for an unknown key too.
      key := text
      member.staticKey = &key
      member.dynamicKey = nil
    }
    return member, true
  default:
    return referenceMember{}, false
  }
}

// constantInitializer returns what the `const` that the identifier reads was set
// to, or nil.
func constantInitializer(ctx *Context, identifier *shimast.Node) *shimast.Node {
  binding := lexicalScopesOf(ctx, identifier).bindingOf(identifier)
  if binding == nil || binding.declaration.Kind != shimast.KindVariableDeclaration {
    return nil
  }
  declaration := binding.declaration.AsVariableDeclaration()
  if declaration.Name() != binding.name || !shimast.IsConst(binding.declaration.Parent) {
    return nil
  }
  return declaration.Initializer
}

// staticPropertyName returns the key that a property name declares, and whether
// the syntax alone tells it: `a`, `"a"` and `["a"]` declare one key, `[a]` and
// `#a` none.
func staticPropertyName(name *shimast.Node) (string, bool) {
  if name == nil {
    return "", false
  }
  switch name.Kind {
  case shimast.KindIdentifier:
    return identifierText(name), true
  case shimast.KindComputedPropertyName:
    return referenceStaticPropertyKey(name.Expression())
  }
  return referenceStaticPropertyKey(name)
}

// namesKey reports whether name declares the key.
func namesKey(name *shimast.Node, key string) bool {
  text, known := staticPropertyName(name)
  return known && text == key
}

// objectProperty returns the first property of an object literal that declares
// the key, or nil.
func objectProperty(object *shimast.Node, key string) *shimast.Node {
  if object == nil || object.Kind != shimast.KindObjectLiteralExpression {
    return nil
  }
  for _, property := range object.AsObjectLiteralExpression().Properties.Nodes {
    if namesKey(property.Name(), key) {
      return property
    }
  }
  return nil
}

// objectPropertyValue returns the value that an object literal spells for the
// key, or nil. A shorthand, a method and an accessor spell none.
func objectPropertyValue(object *shimast.Node, key string) *shimast.Node {
  property := objectProperty(object, key)
  if property == nil || property.Kind != shimast.KindPropertyAssignment {
    return nil
  }
  return stripParens(property.AsPropertyAssignment().Initializer)
}

// referenceStaticPropertyKey returns the property key that an expression in
// brackets evaluates to, and whether the syntax alone tells it.
func referenceStaticPropertyKey(node *shimast.Node) (string, bool) {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return "", false
  }
  value, kind, ok := referencePrimitiveValue(node)
  if ok {
    if kind == "bigint" {
      value = strings.TrimSuffix(value, "n")
    }
    return value, true
  }
  if node.Kind != shimast.KindPrefixUnaryExpression {
    return "", false
  }
  prefix := node.AsPrefixUnaryExpression()
  if prefix == nil || prefix.Operand == nil {
    return "", false
  }
  value, kind, ok = referencePrimitiveValue(prefix.Operand)
  if !ok || (kind != "number" && kind != "bigint") {
    return "", false
  }
  value = strings.TrimSuffix(value, "n")
  switch prefix.Operator {
  case shimast.KindPlusToken:
    return value, kind == "number"
  case shimast.KindMinusToken:
    if strings.Trim(value, "0.") == "" {
      return "0", true
    }
    return "-" + value, true
  default:
    return "", false
  }
}

// referencePrimitiveValue returns a normalized value plus a runtime-kind tag.
// The tag keeps numerically similar values such as `1` and `1n` distinct when
// they are receivers; referenceStaticPropertyKey intentionally collapses them
// later because JavaScript converts both to the same string property key.
func referencePrimitiveValue(node *shimast.Node) (value, kind string, ok bool) {
  if node == nil {
    return "", "", false
  }
  switch node.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return stringLiteralText(node), "string", true
  case shimast.KindNumericLiteral:
    return numericLiteralText(node), "number", true
  case shimast.KindBigIntLiteral:
    return numericLiteralText(node), "bigint", true
  case shimast.KindTrueKeyword:
    return "true", "boolean", true
  case shimast.KindFalseKeyword:
    return "false", "boolean", true
  case shimast.KindNullKeyword:
    return "null", "null", true
  default:
    return "", "", false
  }
}

// isMatchingPropertyAccess reports whether `node` reads the chain
// `head.tail[0].tail[1]…`. Useful for detecting `obj.__proto__` or
// `console.log` shapes regardless of nesting.
func isMatchingPropertyAccess(node *shimast.Node, head string, tail ...string) bool {
  if node == nil || node.Kind != shimast.KindPropertyAccessExpression {
    return false
  }
  chain := []*shimast.Node{}
  cur := node
  for cur != nil && cur.Kind == shimast.KindPropertyAccessExpression {
    access := cur.AsPropertyAccessExpression()
    if access == nil {
      return false
    }
    chain = append([]*shimast.Node{access.Name()}, chain...)
    cur = access.Expression
  }
  if cur == nil || identifierText(cur) != head {
    return false
  }
  if len(chain) != len(tail) {
    return false
  }
  for i, want := range tail {
    if identifierText(chain[i]) != want {
      return false
    }
  }
  return true
}

// isLiteralBoolean returns the boolean value (and ok=true) for a
// `KindTrueKeyword` / `KindFalseKeyword` literal. Other nodes return
// (false, false).
func isLiteralBoolean(node *shimast.Node) (bool, bool) {
  if node == nil {
    return false, false
  }
  switch node.Kind {
  case shimast.KindTrueKeyword:
    return true, true
  case shimast.KindFalseKeyword:
    return false, true
  }
  return false, false
}

// isLiteralExpression returns true for nodes whose value is intrinsically
// truthy / falsy at parse time — these flag `no-constant-condition` etc.
func isLiteralExpression(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  switch node.Kind {
  case
    shimast.KindStringLiteral,
    shimast.KindNumericLiteral,
    shimast.KindBigIntLiteral,
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindRegularExpressionLiteral,
    shimast.KindTrueKeyword,
    shimast.KindFalseKeyword,
    shimast.KindNullKeyword:
    return true
  }
  return false
}

// callCalleeName returns the simple-identifier callee of a CallExpression
// (e.g. `eval` from `eval("...")`). Returns "" when the callee is more
// complex than a bare identifier.
func callCalleeName(call *shimast.CallExpression) string {
  if call == nil || call.Expression == nil {
    return ""
  }
  return identifierText(call.Expression)
}

// numericLiteralText returns the literal text of a numeric / bigint
// literal, normalized for the comparisons rules need (`-0`, `0xFF`).
func numericLiteralText(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  switch node.Kind {
  case shimast.KindNumericLiteral:
    if lit := node.AsNumericLiteral(); lit != nil {
      return lit.Text
    }
  case shimast.KindBigIntLiteral:
    if lit := node.AsBigIntLiteral(); lit != nil {
      return lit.Text
    }
  }
  return ""
}

// stringLiteralText returns the value of a string-shaped literal:
// StringLiteral or NoSubstitutionTemplateLiteral. The parser leaves the entities
// in the string of a JSX attribute, which are decoded here as the compiler does.
func stringLiteralText(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  switch node.Kind {
  case shimast.KindStringLiteral:
    text := node.AsStringLiteral().Text
    if node.Parent != nil && node.Parent.Kind == shimast.KindJsxAttribute {
      return shimcompiler.DecodeJsxEntities(text)
    }
    return text
  case shimast.KindNoSubstitutionTemplateLiteral:
    if lit := node.AsNoSubstitutionTemplateLiteral(); lit != nil {
      return lit.Text
    }
  }
  return ""
}

// walkDescendants visits node and every child the code below it spells,
// depth-first. It leaves out what the parser copied from a JSDoc comment, as
// the engine does for built-in rules: a finding there blames a comment, and a
// fix would rewrite it. A search for the uses of a name takes
// walkDescendantsWithJSDoc.
//
// The naive recursive shape `node.ForEachChild(func(child) bool {
// walkDescendants(child, visit); return false })` allocates one
// closure per recursive call (the inner func captures `visit` and
// the outer function reference), so a subtree of N nodes costs N
// closure allocations. The struct walker below caches the
// `ForEachChild` callback as a method value bound once to the
// walker, dropping that cost to one allocation per `walkDescendants`
// call regardless of subtree size.
func walkDescendants(node *shimast.Node, visit func(*shimast.Node)) {
  if node == nil {
    return
  }
  w := &descendantsWalker{visit: visit}
  w.childCB = w.visitChild
  w.walk(node)
}

// walkDescendantsWithJSDoc visits node and every child below it, also the types
// of JSDoc comments, which use the names of the code.
func walkDescendantsWithJSDoc(node *shimast.Node, visit func(*shimast.Node)) {
  if node == nil {
    return
  }
  w := &descendantsWalker{visit: visit, jsdoc: true}
  w.childCB = w.visitChild
  w.walk(node)
}

type descendantsWalker struct {
  visit   func(*shimast.Node)
  childCB func(*shimast.Node) bool
  jsdoc   bool
}

func (w *descendantsWalker) walk(node *shimast.Node) {
  if node == nil {
    return
  }
  w.visit(node)
  node.ForEachChild(w.childCB)
}

func (w *descendantsWalker) visitChild(child *shimast.Node) bool {
  if w.jsdoc || !isJSDocGraft(child) {
    w.walk(child)
  }
  return false
}

// assignmentTargetIdentifiers collects the Identifier nodes written by an
// assignment's left-hand side. A bare Identifier yields one node. A
// destructuring-assignment target — parsed as an ArrayLiteralExpression
// (`[a, b] = …`) or ObjectLiteralExpression (`({a} = …)`) rather than a
// binding pattern — is walked so every nested write position is counted:
// array elements, object property values, shorthand properties, defaults
// (`[a = 1]`, `{a = 1}`), nested patterns, and rest elements.
//
// TypeScript assertion wrappers are transparent in reference position, so
// `as`, angle-bracket assertions, `satisfies`, non-null assertions, and
// parentheses are unwrapped recursively wherever they appear in a target.
// Property names in `{key: target}` are read positions, not writes, so only
// the property value contributes; member-access targets (`obj.x`) declare no
// local binding and are skipped. Returns nil for other shapes.
func assignmentTargetIdentifiers(node *shimast.Node) []*shimast.Node {
  if node == nil {
    return nil
  }
  if node.Kind == shimast.KindIdentifier {
    return []*shimast.Node{node}
  }
  var identifiers []*shimast.Node
  forEachAssignmentTarget(node, func(target *shimast.Node) {
    if target.Kind == shimast.KindIdentifier {
      identifiers = append(identifiers, target)
    }
  })
  return identifiers
}

// valueSymbolAtIdentifier returns the checker symbol for an identifier in a
// value position. A shorthand property assignment needs the checker's
// dedicated value-symbol query because GetSymbolAtLocation resolves the
// syntactic property name rather than the binding written by `({name} = value)`.
func valueSymbolAtIdentifier(ctx *Context, identifier *shimast.Node) *shimast.Symbol {
  if ctx == nil || ctx.Checker == nil || identifier == nil || identifier.Kind != shimast.KindIdentifier {
    return nil
  }
  if parent := identifier.Parent; parent != nil && parent.Kind == shimast.KindShorthandPropertyAssignment {
    if shorthand := parent.AsShorthandPropertyAssignment(); shorthand != nil && shorthand.Name() == identifier {
      return ctx.Checker.GetShorthandAssignmentValueSymbol(parent)
    }
  }
  return ctx.Checker.GetSymbolAtLocation(identifier)
}

// canonicalValueSymbol resolves an identifier in value position and
// normalizes exported local/export pairs and declaration merges to one binding
// identity. TypeScript binds an exported declaration to both a local symbol
// (used by references in the declaring module) and its ExportSymbol (returned
// for the declaration name), so both sides must converge before comparison.
// Rules that protect declarations from writes use this for both the
// declaration name and every modifying reference, including shorthand
// destructuring targets.
func canonicalValueSymbol(ctx *Context, identifier *shimast.Node) *shimast.Symbol {
  symbol := valueSymbolAtIdentifier(ctx, identifier)
  if symbol == nil {
    return nil
  }
  if shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsExportValue != 0 && shimast.SymbolExportSymbolOf(symbol) != nil {
    symbol = shimast.SymbolExportSymbolOf(symbol)
  }
  return ctx.Checker.GetMergedSymbol(symbol)
}

// writeTargetIdentifiers returns every identifier written by one reference-
// modifying syntax node. It recognizes assignment operators, update
// expressions, and expression initializers of for-in/of statements; nested
// destructuring and TypeScript assertion wrappers are delegated to the shared
// assignment-target walker.
//
// Walking all nodes can encounter a destructuring default both through its
// outer pattern and as a nested binary expression. Callers that report a full
// tree must therefore deduplicate the returned identifier nodes.
func writeTargetIdentifiers(node *shimast.Node) []*shimast.Node {
  if node == nil {
    return nil
  }
  switch node.Kind {
  case shimast.KindBinaryExpression:
    expression := node.AsBinaryExpression()
    if expression != nil && expression.OperatorToken != nil &&
      isAssignmentOperator(expression.OperatorToken.Kind) {
      return assignmentTargetIdentifiers(expression.Left)
    }
  case shimast.KindPrefixUnaryExpression:
    expression := node.AsPrefixUnaryExpression()
    if expression != nil &&
      (expression.Operator == shimast.KindPlusPlusToken || expression.Operator == shimast.KindMinusMinusToken) {
      return assignmentTargetIdentifiers(expression.Operand)
    }
  case shimast.KindPostfixUnaryExpression:
    expression := node.AsPostfixUnaryExpression()
    if expression != nil &&
      (expression.Operator == shimast.KindPlusPlusToken || expression.Operator == shimast.KindMinusMinusToken) {
      return assignmentTargetIdentifiers(expression.Operand)
    }
  case shimast.KindForInStatement, shimast.KindForOfStatement:
    statement := node.AsForInOrOfStatement()
    if statement != nil && statement.Initializer != nil &&
      statement.Initializer.Kind != shimast.KindVariableDeclarationList {
      return assignmentTargetIdentifiers(statement.Initializer)
    }
  }
  return nil
}

// isDestructuringAssignmentTarget reports whether node belongs to the left
// side of a destructuring assignment. TypeScript-Go represents those targets
// as array/object literal expressions rather than binding-pattern nodes.
// Property keys, computed names, and default-value expressions are reads and
// therefore stop the target walk.
func isDestructuringAssignmentTarget(node *shimast.Node) bool {
  child := node
  for child != nil && child.Parent != nil {
    parent := child.Parent
    switch parent.Kind {
    case shimast.KindBindingElement:
      binding := parent.AsBindingElement()
      if binding != nil &&
        (binding.PropertyName == child || binding.Initializer == child) {
        return false
      }
    case shimast.KindPropertyAssignment:
      property := parent.AsPropertyAssignment()
      if property != nil && property.Name() == child {
        return false
      }
    case shimast.KindShorthandPropertyAssignment:
      property := parent.AsShorthandPropertyAssignment()
      if property != nil && property.ObjectAssignmentInitializer == child {
        return false
      }
    case shimast.KindComputedPropertyName:
      return false
    case shimast.KindForInStatement, shimast.KindForOfStatement:
      statement := parent.AsForInOrOfStatement()
      return statement != nil && statement.Initializer == child
    case shimast.KindBinaryExpression:
      expression := parent.AsBinaryExpression()
      if expression == nil || expression.OperatorToken == nil ||
        expression.OperatorToken.Kind != shimast.KindEqualsToken {
        return false
      }
      return expression.Left == child
    case shimast.KindParenthesizedExpression,
      shimast.KindAsExpression,
      shimast.KindSatisfiesExpression,
      shimast.KindNonNullExpression,
      shimast.KindTypeAssertionExpression,
      shimast.KindArrayLiteralExpression,
      shimast.KindObjectLiteralExpression,
      shimast.KindSpreadElement,
      shimast.KindSpreadAssignment:
      // Transparent: the target position is decided further up.
    default:
      // Any other ancestor (a member access, call, argument list, declaration)
      // evaluates `child` as an ordinary expression, so it is not a target.
      return false
    }
    child = parent
  }
  return false
}

// forEachAssignmentTarget visits every reference that an assignment target
// writes: the identifiers and members at the ends of a destructuring pattern, or
// the target itself. It descends only through write-target positions, so a
// property key, a computed member or a default value is never visited.
func forEachAssignmentTarget(node *shimast.Node, visit func(*shimast.Node)) {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return
  }
  switch node.Kind {
  case shimast.KindIdentifier, shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
    visit(node)
  case shimast.KindArrayLiteralExpression:
    for _, element := range node.AsArrayLiteralExpression().Elements.Nodes {
      forEachAssignmentTarget(element, visit)
    }
  case shimast.KindObjectLiteralExpression:
    for _, property := range node.AsObjectLiteralExpression().Properties.Nodes {
      forEachAssignmentTarget(property, visit)
    }
  case shimast.KindSpreadElement:
    forEachAssignmentTarget(node.AsSpreadElement().Expression, visit)
  case shimast.KindSpreadAssignment:
    forEachAssignmentTarget(node.AsSpreadAssignment().Expression, visit)
  case shimast.KindShorthandPropertyAssignment:
    // `{a}` and `{a = 1}`: the property name is the write target, and an
    // ObjectAssignmentInitializer is a default value.
    forEachAssignmentTarget(node.AsShorthandPropertyAssignment().Name(), visit)
  case shimast.KindPropertyAssignment:
    // `{key: target}`: only the value is written to.
    forEachAssignmentTarget(node.AsPropertyAssignment().Initializer, visit)
  case shimast.KindBinaryExpression:
    // A default inside a pattern (`[a = 1]`, `{key: a = 1}`) parses as an
    // `=` BinaryExpression; only its left side is the write target.
    if expression := node.AsBinaryExpression(); expression.OperatorToken.Kind == shimast.KindEqualsToken {
      forEachAssignmentTarget(expression.Left, visit)
    }
  }
}

// isDestructuringDefaultAssignment distinguishes the `a = 1` syntax inside
// `[a = 1]` or `{a = 1}` from a second assignment. A real assignment nested
// in the default expression's right side leaves the outer target path and is
// therefore not classified as a default.
func isDestructuringDefaultAssignment(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  current := node
  for parent := node.Parent; parent != nil; parent = parent.Parent {
    switch parent.Kind {
    case shimast.KindParenthesizedExpression,
      shimast.KindArrayLiteralExpression,
      shimast.KindObjectLiteralExpression,
      shimast.KindPropertyAssignment,
      shimast.KindSpreadElement,
      shimast.KindSpreadAssignment:
      current = parent
      continue
    case shimast.KindShorthandPropertyAssignment:
      return false
    case shimast.KindBinaryExpression:
      expression := parent.AsBinaryExpression()
      return expression != nil && expression.OperatorToken != nil &&
        isAssignmentOperator(expression.OperatorToken.Kind) &&
        current.Pos() >= expression.Left.Pos() && current.End() <= expression.Left.End()
    default:
      return false
    }
  }
  return false
}

// isLiteralLike reports whether `node` (after stripping parentheses) is a
// compile-time constant expression: a bare literal or a unary `+`/`-`
// applied to a numeric or bigint literal. Used by rules that flag
// constant-valued operands (e.g. `no-constant-condition`).
func isLiteralLike(node *shimast.Node) bool {
  node = stripParens(node)
  if node == nil {
    return false
  }
  if isLiteralExpression(node) {
    return true
  }
  if node.Kind == shimast.KindPrefixUnaryExpression {
    prefix := node.AsPrefixUnaryExpression()
    if prefix == nil {
      return false
    }
    switch prefix.Operator {
    case shimast.KindPlusToken, shimast.KindMinusToken:
      return prefix.Operand != nil &&
        (prefix.Operand.Kind == shimast.KindNumericLiteral || prefix.Operand.Kind == shimast.KindBigIntLiteral)
    }
  }
  return false
}
