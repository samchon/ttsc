package linthost

import (
  "regexp"
  "slices"
  "sort"
  "strconv"
  "strings"
  "unicode"
  "unicode/utf16"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// regexpSourceRule implements the rules of eslint-plugin-regexp that the source
// text decides. It reads regex literals only. The pattern of a `RegExp(...)`
// call can be any expression, whose value the file need not show.
type regexpSourceRule struct {
  name  string
  check func(regexpLiteralParts) bool
  // repair turns an accepted finding into the correction the check already
  // located. A rule without one stays diagnostic-only.
  repair func(regexpLiteralParts) regexpRepair
}

type regexpLiteralParts struct {
  // start is the literal's offset in the source file. Repairs are computed in
  // literal-relative coordinates and lifted onto the file through it.
  start   int
  raw     string
  pattern string
  flags   string
  parsed  *regexpParsed
}

// regexpParsed is the syntax tree of a literal, or no tree when the parser
// rejects the literal. The rules that visit the literal read one tree.
type regexpParsed struct {
  settled bool
  tree    *regexRegExpNode
}

// tree returns the syntax tree of the literal, which no rule may change, or nil
// when the parser rejects it.
func (parts regexpLiteralParts) tree() *regexRegExpNode {
  if parsed := parts.parsed; !parsed.settled {
    parsed.settled = true
    if tree, err := regexParseLiteral(parts.raw); err == nil {
      parsed.tree = tree
    }
  }
  return parts.parsed.tree
}

// patternOffset is where the pattern begins inside `raw`, past the opening `/`.
func (regexpLiteralParts) patternOffset() int { return 1 }

// flagsOffset is where the flag run begins inside `raw`, past the closing `/`.
func (parts regexpLiteralParts) flagsOffset() int { return len(parts.pattern) + 2 }

// regexpRepair is the correction a regexp rule computed for one literal.
//
// Its edits are relative to the literal's own text, so a rule never handles
// file coordinates; `Check` validates and lifts the whole repair in one place.
type regexpRepair struct {
  // message replaces regexpRuleMessage when non-empty, for a rule whose
  // finding can name the exact thing it located.
  message string
  // fix is the one correct rewrite, applied by `ttsc fix`.
  fix []TextEdit
  // suggestions are competing rewrites only the author can choose between.
  suggestions []Suggestion
}

func (r regexpSourceRule) Name() string { return r.name }
func (regexpSourceRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindRegularExpressionLiteral}
}
func (r regexpSourceRule) Check(ctx *Context, node *shimast.Node) {
  parts, ok := parseRegexpLiteralParts(ctx, node)
  if !ok || r.check == nil || !r.check(parts) {
    return
  }
  message := regexpRuleMessage(r.name)
  if r.repair == nil {
    ctx.Report(node, message)
    return
  }
  repair := r.repair(parts)
  if repair.message != "" {
    message = repair.message
  }
  suggestions := make([]Suggestion, 0, len(repair.suggestions))
  for _, suggestion := range repair.suggestions {
    edits := parts.acceptEdits(suggestion.Edits)
    if len(edits) == 0 {
      continue
    }
    suggestions = append(suggestions, Suggestion{Title: suggestion.Title, Edits: edits})
  }
  ctx.ReportFixSuggestions(node, message, parts.acceptEdits(repair.fix), suggestions...)
}

// acceptEdits validates one candidate rewrite of this literal and lifts it into
// file coordinates, or returns nil to leave the finding without that edit.
//
// The gate is the compiler's own regexp parser applied to the rewritten literal
// as a whole. Every repair here is a splice into live regex syntax, where a
// locally correct edit can still leave a pattern the engine rejects: `/{1,}/`
// carries no atom, so its brace run is an Annex B literal rather than a
// quantifier, and rewriting it to `/+/` yields "nothing to repeat". Rules stay
// free to compute the ideal edit and cannot emit one that fails to parse.
//
// Validity is not equivalence. That a rewrite still parses says nothing about
// whether it matches the same strings, so preserving semantics remains each
// rule's own burden -- this only keeps a syntactically broken edit off disk.
func (parts regexpLiteralParts) acceptEdits(edits []TextEdit) []TextEdit {
  rewritten, ok := applyRegexpLiteralEdits(parts.raw, edits)
  if !ok || rewritten == parts.raw {
    return nil
  }
  if !shimscanner.IsValidRegularExpressionLiteral(rewritten) {
    return nil
  }
  shifted := make([]TextEdit, 0, len(edits))
  for _, edit := range edits {
    shifted = append(shifted, TextEdit{
      Pos:  parts.start + edit.Pos,
      End:  parts.start + edit.End,
      Text: edit.Text,
    })
  }
  return shifted
}

// applyRegexpLiteralEdits splices literal-relative edits into `raw`. It reports
// false for an empty, out-of-bounds, or overlapping edit set rather than
// producing text from a half-applied rewrite.
func applyRegexpLiteralEdits(raw string, edits []TextEdit) (string, bool) {
  if len(edits) == 0 {
    return "", false
  }
  ordered := make([]TextEdit, len(edits))
  copy(ordered, edits)
  sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].Pos < ordered[j].Pos })
  boundary := 0
  for _, edit := range ordered {
    if edit.Pos < boundary || edit.End < edit.Pos || edit.End > len(raw) {
      return "", false
    }
    boundary = edit.End
  }
  out := raw
  for i := len(ordered) - 1; i >= 0; i-- {
    out = out[:ordered[i].Pos] + ordered[i].Text + out[ordered[i].End:]
  }
  return out, true
}

type regexpNoUselessEscapeAlias struct{}

func (regexpNoUselessEscapeAlias) Name() string { return "regexp/no-useless-escape" }
func (regexpNoUselessEscapeAlias) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindRegularExpressionLiteral}
}
func (regexpNoUselessEscapeAlias) Check(ctx *Context, node *shimast.Node) {
  pos, end := tokenRange(ctx.File, node)
  if pos < 0 {
    return
  }
  reportRegexEscapes(ctx, ctx.File.Text()[pos:end], pos)
}

type regexpLiteralKey struct{}

// regexpLiteral is the literal a walk met last. The walk calls the rules of one
// literal in a row, so they all find it here.
type regexpLiteral struct {
  node  *shimast.Node
  parts regexpLiteralParts
  ok    bool
}

func parseRegexpLiteralParts(ctx *Context, node *shimast.Node) (regexpLiteralParts, bool) {
  if cached, ok := ctx.fileValue(regexpLiteralKey{}); ok {
    if literal := cached.(*regexpLiteral); literal.node == node {
      return literal.parts, literal.ok
    }
  }
  literal := &regexpLiteral{node: node}
  literal.parts, literal.ok = splitRegexpLiteral(ctx, node)
  ctx.setFileValue(regexpLiteralKey{}, literal)
  return literal.parts, literal.ok
}

func splitRegexpLiteral(ctx *Context, node *shimast.Node) (regexpLiteralParts, bool) {
  // `nodeText` and `tokenRange` skip the same leading trivia, so the text a
  // repair reasons about always begins at exactly `start` in the file.
  start, _ := tokenRange(ctx.File, node)
  raw := nodeText(ctx.File, node)
  if start < 0 || len(raw) < 2 || raw[0] != '/' {
    return regexpLiteralParts{}, false
  }
  closing := strings.LastIndexByte(raw, '/')
  if closing <= 0 {
    return regexpLiteralParts{}, false
  }
  return regexpLiteralParts{
    start:   start,
    raw:     raw,
    pattern: raw[1:closing],
    flags:   raw[closing+1:],
    parsed:  &regexpParsed{},
  }, true
}

func regexpRuleMessage(name string) string {
  switch name {
  case "regexp/no-control-character":
    return "Unexpected control character in regular expression."
  case "regexp/no-dupe-characters-character-class":
    return "Unexpected duplicate character in character class."
  case "regexp/no-empty-alternative":
    return "Unexpected empty alternative."
  case "regexp/no-empty-capturing-group":
    return "Unexpected empty capturing group."
  case "regexp/no-empty-character-class":
    return "Unexpected empty character class."
  case "regexp/no-empty-group":
    return "Unexpected empty group."
  case "regexp/no-empty-lookarounds-assertion":
    return "Unexpected empty lookaround assertion."
  case "regexp/no-useless-character-class":
    return "Unexpected character class with one member."
  case "regexp/no-useless-flag":
    return "Unexpected useless regular expression flag."
  case "regexp/no-useless-quantifier":
    return "Unexpected useless quantifier."
  case "regexp/no-useless-two-nums-quantifier":
    return "Unexpected quantifier with equal minimum and maximum."
  case "regexp/no-zero-quantifier":
    return "Unexpected quantifier that repeats zero times."
  case "regexp/prefer-d":
    return "Prefer \\d over [0-9]."
  case "regexp/prefer-plus-quantifier":
    return "Prefer + over {1,}."
  case "regexp/prefer-question-quantifier":
    return "Prefer ? over {0,1}."
  case "regexp/prefer-star-quantifier":
    return "Prefer * over {0,}."
  case "regexp/prefer-w":
    return "Prefer \\w over [A-Za-z0-9_]."
  case "regexp/require-unicode-regexp":
    return "Regular expression should use the u or v flag."
  case "regexp/require-unicode-sets-regexp":
    return "Regular expression should use the v flag."
  case "regexp/sort-flags":
    return "Regular expression flags should be sorted."
  default:
    return "Unexpected regular expression pattern."
  }
}

// regexpHasNode accepts a literal whose syntax tree holds a matching node. The
// tree tells an escaped `\(` or `\|` from the token it looks like. A literal
// the parser rejects has no finding.
func regexpHasNode(match func(regexNode) bool) func(regexpLiteralParts) bool {
  return func(parts regexpLiteralParts) bool {
    parsed := parts.tree()
    if parsed == nil {
      return false
    }
    found := false
    regexWalk(parsed, func(node regexNode, _ *regexSlot) {
      found = found || match(node)
    })
    return found
  }
}

// regexpBodyIsEmpty reports whether every alternative of a group's body is
// empty.
func regexpBodyIsEmpty(body regexNode) bool {
  if body == nil {
    return true
  }
  disjunction, ok := body.(*regexDisjunctionNode)
  return ok && regexpBodyIsEmpty(disjunction.Left) && regexpBodyIsEmpty(disjunction.Right)
}

func regexpIsEmptyAlternative(node regexNode) bool {
  disjunction, ok := node.(*regexDisjunctionNode)
  return ok && (disjunction.Left == nil || disjunction.Right == nil)
}

func regexpIsEmptyCapturingGroup(node regexNode) bool {
  group, ok := node.(*regexGroupNode)
  return ok && group.Capturing && regexpBodyIsEmpty(group.Expression)
}

func regexpIsEmptyGroup(node regexNode) bool {
  group, ok := node.(*regexGroupNode)
  return ok && !group.Capturing && regexpBodyIsEmpty(group.Expression)
}

func regexpIsEmptyLookaround(node regexNode) bool {
  assertion, ok := node.(*regexAssertionNode)
  return ok && strings.HasPrefix(assertion.Kind, "Look") && regexpBodyIsEmpty(assertion.Assertion)
}

// regexpHasEmptyCharacterClass reports non-negated character classes whose
// parsed element list is empty. The compiler's regexp parser is the syntax
// authority; the structural walk runs only after that parser accepts the full
// literal, so malformed escapes, flags, and class-set expressions cannot
// create lint findings.
func regexpHasEmptyCharacterClass(parts regexpLiteralParts) bool {
  if !shimscanner.IsValidRegularExpressionLiteral(parts.raw) {
    return false
  }
  unicodeSets := strings.Contains(parts.flags, "v")
  depth := 0
  for i := 0; i < len(parts.pattern); i++ {
    switch parts.pattern[i] {
    case '\\':
      i++
    case '[':
      if depth != 0 && !unicodeSets {
        continue
      }
      depth++
      content := i + 1
      negated := content < len(parts.pattern) && parts.pattern[content] == '^'
      if negated {
        content++
      }
      if !negated && content < len(parts.pattern) && parts.pattern[content] == ']' {
        return true
      }
    case ']':
      if depth > 0 {
        depth--
      }
    }
  }
  return false
}

func regexpQuantifierIsZero(quantifier regexpQuantifier) bool {
  return quantifier.min == 0 && (!quantifier.hasComma || quantifier.max == 0)
}

func regexpQuantifierIsTwoNums(quantifier regexpQuantifier) bool {
  return quantifier.hasComma && quantifier.min == quantifier.max && quantifier.min >= 0
}

// regexpQuantifierIsUseless reports a constant-one count, `{1}` or `{1,1}`.
func regexpQuantifierIsUseless(quantifier regexpQuantifier) bool {
  return quantifier.min == 1 && (!quantifier.hasComma || quantifier.max == 1)
}

// regexpHasUselessQuantifier reports a quantifier without which the literal
// matches the same text.
func regexpHasUselessQuantifier(parts regexpLiteralParts) bool {
  return scanRegexpQuantifiers(parts, regexpQuantifierIsUseless) || regexpHasNode(regexpRepeatsForNothing)(parts)
}

// regexpRepeatsForNothing reports a repetition of an element that can only match
// the empty string, and a greedy `?` on an element that already falls back to it.
// An element that only asserts, as in `(?:\b)+`, needs a quantifier just to become
// optional.
func regexpRepeatsForNothing(node regexNode) bool {
  repetition, ok := node.(*regexRepetitionNode)
  if !ok {
    return false
  }
  from, to, bounded := regexExtractFromTo(repetition.Quantifier)
  element := regexpEmptinessOf(repetition.Expression)
  return element.always ||
    from >= 1 && element.zeroLength ||
    from == 0 && bounded && to == 1 && repetition.Quantifier.Greedy && element.last
}

// regexpEmptiness tells how a part of a pattern matches the empty string.
type regexpEmptiness struct {
  // always holds when every path matches it and asserts nothing.
  always bool
  // zeroLength holds when no path consumes a character. It may assert.
  zeroLength bool
  // possible holds when some path may consume no character. It may assert.
  possible bool
  // last holds when the path tried last matches it, asserts nothing, and is the
  // only one to consume no character. A greedy `?` adds just such a path.
  last bool
}

func regexpEmptinessOf(node regexNode) regexpEmptiness {
  empty := regexpEmptiness{always: true, zeroLength: true, possible: true, last: true}
  switch n := node.(type) {
  case nil:
    return empty
  case *regexGroupNode:
    return regexpEmptinessOf(n.Expression)
  case *regexAssertionNode:
    return regexpEmptiness{zeroLength: true, possible: true}
  case *regexBackreferenceNode:
    return regexpEmptiness{possible: true}
  case *regexAlternativeNode:
    whole := empty
    for _, expression := range n.Expressions {
      part := regexpEmptinessOf(expression)
      whole.always = whole.always && part.always
      whole.zeroLength = whole.zeroLength && part.zeroLength
      whole.possible = whole.possible && part.possible
      whole.last = whole.last && part.last
    }
    return whole
  case *regexDisjunctionNode:
    left, right := regexpEmptinessOf(n.Left), regexpEmptinessOf(n.Right)
    always := left.always && right.always
    return regexpEmptiness{
      always:     always,
      zeroLength: left.zeroLength && right.zeroLength,
      possible:   left.possible || right.possible,
      last:       always || !left.possible && right.last,
    }
  case *regexRepetitionNode:
    from, to, bounded := regexExtractFromTo(n.Quantifier)
    if bounded && to == 0 {
      return empty
    }
    element := regexpEmptinessOf(n.Expression)
    return regexpEmptiness{
      always:     element.always,
      zeroLength: element.zeroLength,
      possible:   from == 0 || element.possible,
      last:       element.always || n.Quantifier.Greedy && (from == 0 || element.last),
    }
  }
  return regexpEmptiness{}
}

func regexpQuantifierIsPlus(quantifier regexpQuantifier) bool {
  return quantifier.hasComma && quantifier.min == 1 && quantifier.max == -1
}

func regexpQuantifierIsStar(quantifier regexpQuantifier) bool {
  return quantifier.hasComma && quantifier.min == 0 && quantifier.max == -1
}

func regexpQuantifierIsQuestion(quantifier regexpQuantifier) bool {
  return quantifier.hasComma && quantifier.min == 0 && quantifier.max == 1
}

func regexpQuantifierCheck(accept func(regexpQuantifier) bool) func(regexpLiteralParts) bool {
  return func(parts regexpLiteralParts) bool {
    return scanRegexpQuantifiers(parts, accept)
  }
}

func regexpNeedsUnicodeFlag(parts regexpLiteralParts) bool {
  return !strings.ContainsAny(parts.flags, "uv")
}

func regexpNeedsUnicodeSetsFlag(parts regexpLiteralParts) bool {
  return !strings.Contains(parts.flags, "v")
}

func regexpFlagsUnsorted(parts regexpLiteralParts) bool {
  return regexpSortedFlags(parts.flags) != parts.flags
}

func regexpSortedFlags(flags string) string {
  sorted := []byte(flags)
  sort.SliceStable(sorted, func(i, j int) bool {
    return regexpFlagOrder(sorted[i]) < regexpFlagOrder(sorted[j])
  })
  return string(sorted)
}

// regexpSortFlagsRepair hands back the sorted flag string the check already
// built to decide the finding. A permutation of the flag run cannot change what
// the literal matches, so this is a fix rather than a suggestion.
func regexpSortFlagsRepair(parts regexpLiteralParts) regexpRepair {
  return regexpRepair{fix: []TextEdit{parts.flagEdit(regexpSortedFlags(parts.flags))}}
}

// flagEdit replaces this literal's whole flag run.
func (parts regexpLiteralParts) flagEdit(flags string) TextEdit {
  return TextEdit{
    Pos:  parts.flagsOffset(),
    End:  parts.flagsOffset() + len(parts.flags),
    Text: flags,
  }
}

// regexpFlagsWith inserts `flag` at its canonical `dgimsuvy` position without
// reordering the flags already present, so adding one flag never silently does
// `regexp/sort-flags`' job on an unsorted literal.
func regexpFlagsWith(flags string, flag byte) string {
  if strings.IndexByte(flags, flag) >= 0 {
    return flags
  }
  order := regexpFlagOrder(flag)
  for i := 0; i < len(flags); i++ {
    if regexpFlagOrder(flags[i]) > order {
      return flags[:i] + string(flag) + flags[i:]
    }
  }
  return flags + string(flag)
}

// regexpUnicodeFlagRepair offers `u` and `v` as competing suggestions.
//
// Both satisfy the rule, but their syntax and matching semantics differ from
// legacy mode and from each other. A Unicode-mode choice can change pattern
// behavior, so neither suggestion is applied automatically by `ttsc fix`.
func regexpUnicodeFlagRepair(parts regexpLiteralParts) regexpRepair {
  return regexpRepair{suggestions: []Suggestion{
    {Title: "Add the `u` flag.", Edits: []TextEdit{parts.flagEdit(regexpFlagsWith(parts.flags, 'u'))}},
    {Title: "Add the `v` flag.", Edits: []TextEdit{parts.flagEdit(regexpFlagsWith(parts.flags, 'v'))}},
  }}
}

// regexpUnicodeSetsFlagRepair offers the single `v` rewrite, replacing `u`
// where the literal already carries it. It stays a suggestion for the same
// reason as regexpUnicodeFlagRepair: `v` is a distinct mode with its own
// matching semantics, not a spelling of the existing pattern.
func regexpUnicodeSetsFlagRepair(parts regexpLiteralParts) regexpRepair {
  title, flags := "Add the `v` flag.", parts.flags
  if strings.IndexByte(flags, 'u') >= 0 {
    title = "Replace the `u` flag with `v`."
    flags = strings.Replace(flags, "u", "", 1)
  }
  return regexpRepair{suggestions: []Suggestion{
    {Title: title, Edits: []TextEdit{parts.flagEdit(regexpFlagsWith(flags, 'v'))}},
  }}
}

func regexpFlagOrder(flag byte) int {
  const order = "dgimsuvy"
  if i := strings.IndexByte(order, flag); i >= 0 {
    return i
  }
  return len(order) + int(flag)
}

// regexpHasUselessFlag decides `regexp/no-useless-flag` for the two flags whose
// effect is visible in the pattern alone: `i` (nothing it could re-case) and `m`
// (no `^`/`$` for it to re-anchor).
//
// Both questions are answered on the regexp AST from regex_tree.go rather than
// on a byte scan. `scanRegexpPattern` never enters a character class -- correct
// for the rules that hunt `|`, `(`, `{` outside classes, and correct for `m`
// (`^`/`$` are literals inside a class), but fatal for `i`, because `[a-z]` is
// exactly where the flag earns its keep.
//
// A literal the parser rejects yields no finding at all: the rule tells people
// to delete a flag, so it stays silent whenever it cannot see the whole pattern.
func regexpHasUselessFlag(parts regexpLiteralParts) bool {
  return regexpUselessFlags(parts) != ""
}

// regexpUselessFlags returns every flag the literal carries that its own
// pattern can never exercise, in canonical order.
func regexpUselessFlags(parts regexpLiteralParts) string {
  ignoreCase := strings.Contains(parts.flags, "i")
  multiline := strings.Contains(parts.flags, "m")
  if !ignoreCase && !multiline {
    return ""
  }
  parsed := parts.tree()
  if parsed == nil {
    return ""
  }
  useless := make([]byte, 0, 2)
  if ignoreCase && !regexpNodeIsCaseVariant(parsed.Body, strings.ContainsAny(parts.flags, "uv")) {
    useless = append(useless, 'i')
  }
  if multiline && !regexpNodeHasLineAnchor(parsed.Body) {
    useless = append(useless, 'm')
  }
  return string(useless)
}

// regexpUselessFlagRepair deletes the dead flags the analysis named. The
// analysis is one-sided -- anything it cannot settle counts as using the flag
// -- so an accepted flag is classified as inert for pattern matching and
// removed as a fix. RegExp flag-property observations still change; this
// pattern analysis does not establish equivalence for every object consumer.
func regexpUselessFlagRepair(parts regexpLiteralParts) regexpRepair {
  useless := regexpUselessFlags(parts)
  if useless == "" {
    return regexpRepair{}
  }
  var edits []TextEdit
  for i := 0; i < len(parts.flags); i++ {
    if strings.IndexByte(useless, parts.flags[i]) < 0 {
      continue
    }
    edits = append(edits, TextEdit{
      Pos: parts.flagsOffset() + i,
      End: parts.flagsOffset() + i + 1,
    })
  }
  return regexpRepair{message: regexpUselessFlagMessage(useless), fix: edits}
}

// regexpUselessFlagMessage names the flags rather than leaving the reader to
// rediscover which one the analysis found inert. Only `i` and `m` are ever
// judged, so the list is one or two entries.
func regexpUselessFlagMessage(useless string) string {
  quoted := make([]string, 0, len(useless))
  for i := 0; i < len(useless); i++ {
    quoted = append(quoted, "`"+string(useless[i])+"`")
  }
  if len(quoted) == 1 {
    return "Unexpected useless regular expression flag " + quoted[0] + "."
  }
  return "Unexpected useless regular expression flags " + strings.Join(quoted, " and ") + "."
}

// regexpHasClass reports whether the pattern holds a character class spelled as
// one of `spellings`. Classes nest with the `v` flag alone. Without it, the inner
// bracket of `[[0-9]` is a member of the class it stands in.
func regexpHasClass(spellings ...string) func(regexpLiteralParts) bool {
  return func(parts regexpLiteralParts) bool {
    if strings.Contains(parts.flags, "v") {
      return slices.ContainsFunc(spellings, func(spelling string) bool {
        return regexpPatternHasUnescaped(parts.pattern, "["+spelling+"]")
      })
    }
    return walkRegexpCharacterClasses(parts.pattern, func(content string) bool {
      return slices.Contains(spellings, content)
    })
  }
}

// regexpPatternHasUnescaped reports whether needle occurs with its first byte
// unescaped. A bracket preceded by an odd run of backslashes is a literal
// bracket and opens no character class, so the pattern `\[0-9]` holds no digit
// class. The match is a substring test because a class nested in a `v`-mode class
// is one that the class walk would not see.
func regexpPatternHasUnescaped(pattern, needle string) bool {
  for offset := 0; ; {
    index := strings.Index(pattern[offset:], needle)
    if index < 0 {
      return false
    }
    index += offset
    backslashes := 0
    for cursor := index - 1; cursor >= 0 && pattern[cursor] == '\\'; cursor-- {
      backslashes++
    }
    if backslashes%2 == 0 {
      return true
    }
    offset = index + 1
  }
}

// regexpHasDuplicateClassCharacter compares decoded simple-class characters.
// Unicode modes use code points; legacy classes use UTF-16 code units. Ranges
// and v-mode set expressions remain outside this diagnostic-only subset.
func regexpHasDuplicateClassCharacter(parts regexpLiteralParts) bool {
  if !shimscanner.IsValidRegularExpressionLiteral(parts.raw) {
    return false
  }
  parsed := parts.tree()
  if parsed == nil {
    return false
  }
  unicodeMode := strings.ContainsAny(parts.flags, "uv")
  duplicate := false
  regexWalk(parsed, func(node regexNode, _ *regexSlot) {
    class, ok := node.(*regexClassNode)
    if !ok {
      return
    }
    // Range overlap and opaque v-mode set expressions remain outside this
    // simple-class rule. The existing parser interprets whole escape atoms.
    for _, expression := range class.Expressions {
      if _, rangeElement := expression.(*regexClassRangeNode); rangeElement {
        return
      }
    }
    seen := map[int]bool{}
    record := func(character int) {
      if seen[character] {
        duplicate = true
      }
      seen[character] = true
    }
    for _, expression := range class.Expressions {
      character, ok := expression.(*regexCharNode)
      if !ok || character.codePointIsNaN() {
        continue
      }
      if !unicodeMode && character.CodePoint > 0xffff {
        for _, unit := range utf16.Encode([]rune{rune(character.CodePoint)}) {
          record(int(unit))
        }
      } else {
        record(character.CodePoint)
      }
    }
  })
  return duplicate
}

// regexpHasUselessCharacterClass reports a class whose one member means the same
// without the brackets. As upstream does by default, it leaves `[=]` alone, since
// `/=` at the start of a literal reads as an operator.
func regexpHasUselessCharacterClass(parts regexpLiteralParts) bool {
  pattern := []rune(parts.pattern)
  unicodeMode := strings.ContainsAny(parts.flags, "uv")
  return regexpHasNode(func(node regexNode) bool {
    switch class := node.(type) {
    case *regexClassSetNode:
      return regexpSetNestsOneCharacter(class.Raw)
    case *regexClassNode:
      if class.Negative || len(class.Expressions) != 1 {
        return false
      }
      member := class.Expressions[0]
      if span, ok := member.(*regexClassRangeNode); ok {
        if span.From.codePointIsNaN() || span.To.codePointIsNaN() || span.From.CodePoint != span.To.CodePoint {
          return false
        }
        member = span.From
      }
      if character, ok := member.(*regexCharNode); ok && !regexpLeavesClass(character, unicodeMode) {
        return false
      }
      text := regexGeneratePattern(member)
      if regexSingleCharShouldEscape(text) {
        text = "\\" + text
      }
      return !regexpFuses(string(pattern[:class.LocStart]), text) &&
        !regexpFuses(text, string(pattern[class.LocEnd:]))
    }
    return false
  })(parts)
}

// regexpLeavesClass reports whether a class member keeps its meaning outside the
// brackets. `[\b]` is a backspace, `[\1]` is no backreference and `[\c]` holds two
// characters. Without a Unicode flag, a character beyond U+FFFF is two members, and
// with one, half of a surrogate pair would join the other half beside it.
func regexpLeavesClass(character *regexCharNode, unicodeMode bool) bool {
  switch {
  case character.Value == "\\b", character.Value == "\\c":
    return false
  case character.Kind == "decimal", character.Kind == "oct":
    return strings.HasPrefix(character.Value, "\\0")
  case character.codePointIsNaN():
    return true
  }
  if unicodeMode {
    return character.CodePoint != '=' && !isHighSurrogate(character.CodePoint) && !isLowSurrogate(character.CodePoint)
  }
  return character.CodePoint != '=' && character.CodePoint <= 0xffff
}

// regexpFuses reports whether a token that `before` leaves open would take in the
// start of `after`, as `\1` takes in the `0` of `\1[0]` once the brackets are gone.
func regexpFuses(before, after string) bool {
  if after == "" || !regexpOpenToken.MatchString(before) {
    return false
  }
  next := rune(after[0])
  return isASCIILetter(next) || next >= '0' && next <= '9' || strings.ContainsRune("{},<", next)
}

// regexpOpenToken matches an escape or a count quantifier at the end of a text
// that a following character can extend.
var regexpOpenToken = regexp.MustCompile(
  `(?:^|[^\\])(?:\\\\)*(?:\\(?:c|x[0-9A-Fa-f]?|u[0-9A-Fa-f]{0,3}|[0-9]+|k(?:<\w*)?)|\{[0-9]*,?[0-9]*)$`,
)

// regexpSetNestsOneCharacter reports a letter or digit that stands alone in a
// class nested in a `v`-mode class. The parser keeps such a class as text.
func regexpSetNestsOneCharacter(raw string) bool {
  for i := 1; i+2 < len(raw); i++ {
    switch raw[i] {
    case '\\':
      i++
    case '[':
      member := rune(raw[i+1])
      if raw[i+2] == ']' && (isASCIILetter(member) || member >= '0' && member <= '9') {
        return true
      }
    }
  }
  return false
}

// scanRegexpPattern visits the unescaped bytes outside character classes until
// visit accepts one. In Unicode mode `\u{...}` is one escape, and with the `v`
// flag a class can hold others.
func scanRegexpPattern(parts regexpLiteralParts, visit func(pattern string, i int) bool) bool {
  pattern := parts.pattern
  unicodeMode, nested := strings.ContainsAny(parts.flags, "uv"), strings.Contains(parts.flags, "v")
  depth := 0
  for i := 0; i < len(pattern); i++ {
    switch pattern[i] {
    case '\\':
      i++
      if unicodeMode && strings.HasPrefix(pattern[i:], "u{") {
        i += max(0, strings.IndexByte(pattern[i:], '}'))
      }
    case '[':
      if depth == 0 || nested {
        depth++
      }
    case ']':
      depth = max(0, depth-1)
    default:
      if depth == 0 && visit(pattern, i) {
        return true
      }
    }
  }
  return false
}

// regexpQuantifier is one `{...}` count quantifier located in a pattern.
//
// The span travels with the bounds because every quantifier-shorthand rule in
// this family answers "is this quantifier redundant?" and "what replaces it?"
// from the same scan.
type regexpQuantifier struct {
  // start and end bracket `{`..`}` inclusive-exclusive, relative to the
  // pattern rather than to the whole literal.
  start    int
  end      int
  min      int
  max      int
  hasComma bool
}

// scanRegexpQuantifiers visits every `{n}`, `{n,}` and `{n,m}` in source order.
// A brace run of any other shape, such as `{1,x}`, is literal text.
func scanRegexpQuantifiers(parts regexpLiteralParts, visit func(regexpQuantifier) bool) bool {
  return scanRegexpPattern(parts, func(pattern string, i int) bool {
    if pattern[i] != '{' {
      return false
    }
    body, _, closed := strings.Cut(pattern[i+1:], "}")
    if !closed {
      return false
    }
    low, high, hasComma := strings.Cut(body, ",")
    quantifier := regexpQuantifier{
      start:    i,
      end:      i + len(body) + 2,
      min:      parseRegexpQuantifierNumber(low),
      max:      -1,
      hasComma: hasComma,
    }
    if high != "" {
      if quantifier.max = parseRegexpQuantifierNumber(high); quantifier.max < 0 {
        return false
      }
    }
    return quantifier.min >= 0 && visit(quantifier)
  })
}

// regexpQuantifierRepair builds the repair shared by the quantifier-shorthand
// rules: every `{...}` the rule accepts is rewritten by `rewrite`, and the
// whole set travels as one atomic fix so a literal is never half-canonicalized.
//
// `rewrite` may decline an individual quantifier whose neighbours make the
// rewrite unsafe; the remaining ones still apply.
func regexpQuantifierRepair(
  accept func(regexpQuantifier) bool,
  rewrite func(pattern string, quantifier regexpQuantifier) (string, bool),
) func(regexpLiteralParts) regexpRepair {
  return func(parts regexpLiteralParts) regexpRepair {
    var edits []TextEdit
    scanRegexpQuantifiers(parts, func(quantifier regexpQuantifier) bool {
      if !accept(quantifier) {
        return false
      }
      if text, ok := rewrite(parts.pattern, quantifier); ok {
        edits = append(edits, TextEdit{
          Pos:  parts.patternOffset() + quantifier.start,
          End:  parts.patternOffset() + quantifier.end,
          Text: text,
        })
      }
      return false
    })
    return regexpRepair{fix: edits}
  }
}

// regexpQuantifierSymbol rewrites a count quantifier to its one-character
// shorthand. `{1,}` and `+` bind identically, so a trailing lazy `?` survives
// the swap unchanged.
func regexpQuantifierSymbol(symbol string) func(string, regexpQuantifier) (string, bool) {
  return func(string, regexpQuantifier) (string, bool) { return symbol, true }
}

// regexpQuantifierExactCount collapses `{n,n}` to `{n}`. The braces stay, so
// nothing can fuse with a neighbouring token.
func regexpQuantifierExactCount(_ string, quantifier regexpQuantifier) (string, bool) {
  return "{" + strconv.Itoa(quantifier.min) + "}", true
}

// regexpQuantifierDrop deletes a `{1}` that repeats its atom exactly once.
//
// These following characters make the deletion unsafe. Parsing the result again
// does not catch them, because every such rewrite still parses:
//
//   - `?`, `*`, `+`, or `{`: the braces are the quantifier and the `?` in
//     `/a{1}?/` only makes it lazy, so dropping them turns "exactly one" into
//     "zero or one".
//   - A digit: the braces separate a backreference or octal escape from a
//     digit. `\12` can denote backreference twelve when enough captures exist,
//     or an octal escape in a legacy pattern with fewer captures.
//   - `,` or `}`: the braces end a literal run such as `a{2{1}}`, which would
//     become the quantifier `a{2}`.
//   - A letter after an unfinished escape: `\x4{1}a` would become `\x4a`.
func regexpQuantifierDrop(pattern string, quantifier regexpQuantifier) (string, bool) {
  if quantifier.end >= len(pattern) {
    return "", true
  }
  switch next := pattern[quantifier.end]; {
  case strings.IndexByte("?*+{},", next) >= 0:
    return "", false
  case next >= '0' && next <= '9':
    return "", false
  case isASCIILetter(rune(next)):
    return "", !regexpUnfinishedEscape.MatchString(pattern[:quantifier.start])
  }
  return "", true
}

// regexpUnfinishedEscape matches a legacy `\c`, `\x` or `\u` that lacks some of
// its characters and therefore spells that letter.
var regexpUnfinishedEscape = regexp.MustCompile(`\\(?:c|x[0-9A-Fa-f]?|u[0-9A-Fa-f]{0,3})$`)

func parseRegexpQuantifierNumber(text string) int {
  if text == "" {
    return -1
  }
  for i := 0; i < len(text); i++ {
    if text[i] < '0' || text[i] > '9' {
      return -1
    }
  }
  value, err := strconv.Atoi(text)
  if err != nil {
    return -1
  }
  return value
}

// regexpClassSpan is one character class located in a pattern.
type regexpClassSpan struct {
  // start and end bracket `[`..`]` inclusive-exclusive, relative to the
  // pattern rather than to the whole literal.
  start   int
  end     int
  content string
}

// walkRegexpCharacterClassSpans visits every character class in source order,
// stopping early when visit returns true and reporting whether it did. A `[`
// that opens no class -- an escaped bracket, or one with no closing `]` -- is
// skipped, which is what keeps `/\[0-9]/` from being read as a digit class.
func walkRegexpCharacterClassSpans(pattern string, visit func(regexpClassSpan) bool) bool {
  for i := 0; i < len(pattern); i++ {
    if pattern[i] == '\\' {
      i++
      continue
    }
    if pattern[i] != '[' {
      continue
    }
    start := i + 1
    for j := start; j < len(pattern); j++ {
      if pattern[j] == '\\' {
        j++
        continue
      }
      if pattern[j] == ']' {
        if visit(regexpClassSpan{start: i, end: j + 1, content: pattern[start:j]}) {
          return true
        }
        i = j
        break
      }
    }
  }
  return false
}

func walkRegexpCharacterClasses(pattern string, visit func(content string) bool) bool {
  return walkRegexpCharacterClassSpans(pattern, func(span regexpClassSpan) bool {
    return visit(span.content)
  })
}

// regexpClassShorthandRepair rewrites every character class spelled exactly as
// one of `spellings` into `shorthand`.
//
// The shorthand always begins with a backslash, so it cannot fuse with the
// atom before it the way a bare character could, and it is a complete atom, so
// a following quantifier keeps applying to the same thing.
//
// The class walk is stricter than the substring test that decides the finding
// under `v`: it will not see a spelled-out class nested inside a `v`-mode class,
// so such a literal is reported without a fix rather than rewritten through a
// bracket that is not the class boundary.
func regexpClassShorthandRepair(
  shorthand string,
  spellings ...string,
) func(regexpLiteralParts) regexpRepair {
  return func(parts regexpLiteralParts) regexpRepair {
    var edits []TextEdit
    walkRegexpCharacterClassSpans(parts.pattern, func(span regexpClassSpan) bool {
      for _, spelling := range spellings {
        if span.content != spelling {
          continue
        }
        edits = append(edits, TextEdit{
          Pos:  parts.patternOffset() + span.start,
          End:  parts.patternOffset() + span.end,
          Text: shorthand,
        })
        break
      }
      return false
    })
    return regexpRepair{fix: edits}
  }
}

// regexpCaseFoldScanLimit bounds the fold scan of a single character range.
// The scan exists to prove a range case-*invariant*, so refusing to walk an
// unbounded one costs at most a missed report, never a wrong one. Every script
// block that carries cased letters is orders of magnitude narrower than this.
const regexpCaseFoldScanLimit = 0x20000

// regexpNodeIsCaseVariant reports whether toggling the `i` flag can change what
// the node matches.
//
// Mirrors eslint-plugin-regexp's `isCaseVariant(pattern, flags, false)`, which
// judges a character class element by element rather than as a whole set: an
// element that the flag widens keeps the flag alive even when the class already
// spells both cases out, so `/[a-zA-Z]/i` is case-variant.
//
// The analysis is one-sided. Every construct it cannot settle from the AST --
// a Unicode property escape, a `v`-mode set-notation class, a range too wide to
// fold-scan, an unmodeled node -- counts as case-variant, so the rule stays
// quiet rather than order a load-bearing flag deleted. Backreferences are
// case-variant for a real reason and not merely out of caution: `i` makes the
// backreference comparison itself case-insensitive, so `/(.)\1/i` matches "aA"
// while `/(.)\1/` does not, without a single letter in the source.
func regexpNodeIsCaseVariant(node regexNode, unicodeMode bool) bool {
  switch n := node.(type) {
  case nil:
    return false
  case *regexCharNode:
    return regexpCharIsCaseVariant(n, unicodeMode)
  case *regexClassRangeNode:
    return regexpClassRangeIsCaseVariant(n, unicodeMode)
  case *regexClassNode:
    for _, expression := range n.Expressions {
      if regexpNodeIsCaseVariant(expression, unicodeMode) {
        return true
      }
    }
    return false
  case *regexAlternativeNode:
    for _, expression := range n.Expressions {
      if regexpNodeIsCaseVariant(expression, unicodeMode) {
        return true
      }
    }
    return false
  case *regexDisjunctionNode:
    return regexpNodeIsCaseVariant(n.Left, unicodeMode) ||
      regexpNodeIsCaseVariant(n.Right, unicodeMode)
  case *regexGroupNode:
    // A group name is never matched against the input, so `/(?<year>\d{4})/i`
    // stays case-invariant despite the letters in `year`.
    return regexpNodeIsCaseVariant(n.Expression, unicodeMode)
  case *regexRepetitionNode:
    return regexpNodeIsCaseVariant(n.Expression, unicodeMode)
  case *regexAssertionNode:
    switch n.Kind {
    case "^", "$":
      return false
    case "\\b", "\\B":
      // Word boundaries are defined in terms of `\w`, which grows by U+017F and
      // U+212A under `iu`/`iv`.
      return unicodeMode
    }
    return regexpNodeIsCaseVariant(n.Assertion, unicodeMode)
  case *regexBackreferenceNode:
    // `i` canonicalizes the backreference comparison itself.
    return true
  case *regexUnicodePropertyNode:
    // Whether `\p{...}` is closed under case folding needs the Unicode property
    // tables, not the source text: `\p{Lu}` moves under `i`, `\p{Nd}` does not.
    return true
  case *regexClassSetNode:
    // A `v`-mode set-notation class is kept verbatim by the parser, so its
    // members are not available to judge.
    return true
  }
  // An unmodeled node keeps the flag: silence beats a wrong deletion.
  return true
}

// regexpCharIsCaseVariant reports whether the `i` flag widens what a single
// character node matches.
func regexpCharIsCaseVariant(char *regexCharNode, unicodeMode bool) bool {
  if !char.codePointIsNaN() {
    return regexpRuneIsCaseVariant(rune(char.CodePoint))
  }
  switch char.Kind {
  case "meta":
    switch char.Value {
    case "\\w", "\\W":
      // `\w` is the one character set the flag moves: in Unicode mode
      // Canonicalize folds U+017F and U+212A onto `s` and `k`, so they join the
      // word characters (and leave `\W`).
      return unicodeMode
    case "\\d", "\\D", "\\s", "\\S", ".", "\\b":
      return false
    }
  case "decimal":
    // Annex B `\8` and `\9` match the bare digits.
    return false
  case "control":
    // `\cX` is a control code point, but a dangling `\c` matches the two
    // characters `\` and `c`, and that `c` re-cases.
    return char.Value == "\\c"
  }
  return true
}

// regexpClassRangeIsCaseVariant reports whether the `i` flag widens a character
// class range. A range is case-variant as soon as it contains one code point
// with a case-folded counterpart, because that counterpart may sit outside the
// range.
func regexpClassRangeIsCaseVariant(node *regexClassRangeNode, unicodeMode bool) bool {
  if node.From == nil || node.To == nil {
    return true
  }
  if node.From.codePointIsNaN() || node.To.codePointIsNaN() {
    // Annex B reads `[\d-z]` as three independent members while the AST still
    // models it as a range, so judge the two ends on their own.
    return regexpCharIsCaseVariant(node.From, unicodeMode) ||
      regexpCharIsCaseVariant(node.To, unicodeMode)
  }
  low, high := rune(node.From.CodePoint), rune(node.To.CodePoint)
  if low > high || high-low >= regexpCaseFoldScanLimit {
    return true
  }
  for r := low; r <= high; r++ {
    if regexpRuneIsCaseVariant(r) {
      return true
    }
  }
  return false
}

// regexpRuneIsCaseVariant reports whether a code point has any case-folded
// counterpart.
//
// unicode.SimpleFold walks the simple case-folding orbit, which is exactly the
// equivalence class ECMAScript's Canonicalize builds in `u`/`v` mode. Legacy
// mode canonicalizes more narrowly -- it keeps U+017F, U+212A and U+00DF apart
// from their ASCII or uppercase partners -- so there the orbit is a superset,
// and the rule at worst keeps quiet about a flag it could have reported.
func regexpRuneIsCaseVariant(r rune) bool {
  return unicode.SimpleFold(r) != r
}

// regexpNodeHasLineAnchor reports whether the pattern contains a `^` or `$`
// assertion, the only thing the `m` flag re-defines. Character classes are not
// descended into: `^` and `$` are literal characters in there.
func regexpNodeHasLineAnchor(node regexNode) bool {
  switch n := node.(type) {
  case *regexAssertionNode:
    if n.Kind == "^" || n.Kind == "$" {
      return true
    }
    return regexpNodeHasLineAnchor(n.Assertion)
  case *regexAlternativeNode:
    for _, expression := range n.Expressions {
      if regexpNodeHasLineAnchor(expression) {
        return true
      }
    }
    return false
  case *regexDisjunctionNode:
    return regexpNodeHasLineAnchor(n.Left) || regexpNodeHasLineAnchor(n.Right)
  case *regexGroupNode:
    return regexpNodeHasLineAnchor(n.Expression)
  case *regexRepetitionNode:
    return regexpNodeHasLineAnchor(n.Expression)
  }
  return false
}

func init() {
  Register(regexpSourceRule{name: "regexp/no-control-character", check: func(parts regexpLiteralParts) bool {
    // This plugin also rejects a raw control character behind a backslash.
    return regexContainsControl(parts.pattern, parts.flags) || strings.ContainsFunc(parts.pattern, func(r rune) bool { return r < 0x20 })
  }})
  Register(regexpSourceRule{name: "regexp/no-dupe-characters-character-class", check: regexpHasDuplicateClassCharacter})
  Register(regexpSourceRule{name: "regexp/no-empty-alternative", check: regexpHasNode(regexpIsEmptyAlternative)})
  Register(regexpSourceRule{name: "regexp/no-empty-capturing-group", check: regexpHasNode(regexpIsEmptyCapturingGroup)})
  Register(regexpSourceRule{name: "regexp/no-empty-character-class", check: regexpHasEmptyCharacterClass})
  Register(regexpSourceRule{name: "regexp/no-empty-group", check: regexpHasNode(regexpIsEmptyGroup)})
  Register(regexpSourceRule{name: "regexp/no-empty-lookarounds-assertion", check: regexpHasNode(regexpIsEmptyLookaround)})
  Register(regexpNoMisleadingUnicodeCharacter{})
  Register(regexpSourceRule{name: "regexp/no-useless-character-class", check: regexpHasUselessCharacterClass})
  Register(regexpNoUselessEscapeAlias{})
  Register(regexpSourceRule{
    name:   "regexp/no-useless-flag",
    check:  regexpHasUselessFlag,
    repair: regexpUselessFlagRepair,
  })
  Register(regexpSourceRule{
    name:   "regexp/no-useless-quantifier",
    check:  regexpHasUselessQuantifier,
    repair: regexpQuantifierRepair(regexpQuantifierIsUseless, regexpQuantifierDrop),
  })
  Register(regexpSourceRule{
    name:   "regexp/no-useless-two-nums-quantifier",
    check:  regexpQuantifierCheck(regexpQuantifierIsTwoNums),
    repair: regexpQuantifierRepair(regexpQuantifierIsTwoNums, regexpQuantifierExactCount),
  })
  // `regexp/no-zero-quantifier` stays diagnostic-only: `{0}` requests zero
  // repetitions, so an intended correction may delete the atom or repair the
  // bound, and the rule computes neither.
  Register(regexpSourceRule{
    name:  "regexp/no-zero-quantifier",
    check: regexpQuantifierCheck(regexpQuantifierIsZero),
  })
  Register(regexpSourceRule{
    name:   "regexp/prefer-d",
    check:  regexpHasClass("0-9"),
    repair: regexpClassShorthandRepair("\\d", "0-9"),
  })
  Register(regexpSourceRule{
    name:   "regexp/prefer-plus-quantifier",
    check:  regexpQuantifierCheck(regexpQuantifierIsPlus),
    repair: regexpQuantifierRepair(regexpQuantifierIsPlus, regexpQuantifierSymbol("+")),
  })
  Register(regexpSourceRule{
    name:   "regexp/prefer-question-quantifier",
    check:  regexpQuantifierCheck(regexpQuantifierIsQuestion),
    repair: regexpQuantifierRepair(regexpQuantifierIsQuestion, regexpQuantifierSymbol("?")),
  })
  Register(regexpSourceRule{
    name:   "regexp/prefer-star-quantifier",
    check:  regexpQuantifierCheck(regexpQuantifierIsStar),
    repair: regexpQuantifierRepair(regexpQuantifierIsStar, regexpQuantifierSymbol("*")),
  })
  Register(regexpSourceRule{
    name:   "regexp/prefer-w",
    check:  regexpHasClass("A-Za-z0-9_", "a-zA-Z0-9_"),
    repair: regexpClassShorthandRepair("\\w", "A-Za-z0-9_", "a-zA-Z0-9_"),
  })
  Register(regexpSourceRule{
    name:   "regexp/require-unicode-regexp",
    check:  regexpNeedsUnicodeFlag,
    repair: regexpUnicodeFlagRepair,
  })
  Register(regexpSourceRule{
    name:   "regexp/require-unicode-sets-regexp",
    check:  regexpNeedsUnicodeSetsFlag,
    repair: regexpUnicodeSetsFlagRepair,
  })
  Register(regexpSourceRule{
    name:   "regexp/sort-flags",
    check:  regexpFlagsUnsorted,
    repair: regexpSortFlagsRepair,
  })
}
