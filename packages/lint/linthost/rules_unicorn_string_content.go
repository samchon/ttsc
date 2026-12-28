// unicorn/string-content rewrites configured substrings inside string
// literals and template quasis (e.g. straight quotes -> curly quotes,
// `...` -> `…`). The rule has NO default patterns: behavior depends
// entirely on the user-supplied `patterns: { match: replacement }`
// configuration, so a bare severity is intentionally silent.
//
// Faithful to the current upstream semantics: the first configured
// pattern whose regular expression matches a node's text wins and every
// occurrence is replaced; string literals match on their cooked value
// and are re-quoted with escapes, template quasis match on their raw
// text and re-escape backticks and `${`; gql/html/sql/svg tags and
// `styled.*` member tags exempt their template quasis; JSX attribute
// strings encode the delimiter quote as an HTML entity; `fix: false`
// downgrades the rewrite to an editor suggestion; `selectors` restrict
// the checked nodes through AST selectors.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/rules/string-content.js
package linthost

import (
  "encoding/json"
  "errors"
  "fmt"
  "regexp"
  "slices"
  "sort"
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

const (
  unicornStringContentDefaultMessage    = "Prefer `{{suggest}}` over `{{match}}`."
  unicornStringContentSuggestionMessage = "Replace `{{match}}` with `{{suggest}}`."
)

// unicornStringContentIgnoredIdentifierTags lists template tags whose quasis
// embed foreign languages, mirroring upstream's `ignoredIdentifier` set.
var unicornStringContentIgnoredIdentifierTags = map[string]struct{}{
  "gql":  {},
  "html": {},
  "sql":  {},
  "svg":  {},
}

// unicornStringContentIgnoredMemberObjects lists member-expression tag
// objects (`styled.div`), mirroring upstream's `ignoredMemberExpressionObject`.
var unicornStringContentIgnoredMemberObjects = map[string]struct{}{
  "styled": {},
}

type unicornStringContent struct{ optionsRule }

type unicornStringContentPattern struct {
  match         string
  suggest       string
  fix           bool
  caseSensitive bool
  message       string
  messageSet    bool
  regex         *regexp.Regexp
}

type unicornStringContentOptions struct {
  patterns  []unicornStringContentPattern
  selectors []*astSelector
}

func (unicornStringContent) Name() string           { return "unicorn/string-content" }
func (unicornStringContent) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }

// ValidateOptions is consumed by the engine's optional rule-options
// validation interface so malformed patterns and selectors become a project
// configuration error before any file is linted.
var unicornStringContentOptionsCache = newRuleOptionsCache(parseUnicornStringContentOptions)

func (unicornStringContent) ValidateOptions(raw json.RawMessage) error {
  _, err := unicornStringContentOptionsCache.get(raw)
  return err
}

func (unicornStringContent) Check(ctx *Context, root *shimast.Node) {
  if ctx == nil || ctx.File == nil || root == nil {
    return
  }
  options, err := unicornStringContentOptionsCache.getForContext(ctx)
  if err != nil || len(options.patterns) == 0 {
    // Engine construction already records malformed options as a
    // ConfigError; Check stays side-effect-free for direct calls.
    return
  }
  source := ctx.File.Text()
  for _, target := range collectUnicornStringContentTargets(ctx, options.selectors) {
    checkUnicornStringContentNode(ctx, source, target, options.patterns)
  }
}

// parseUnicornStringContentOptions decodes the single `{patterns, selectors}`
// option slot.
func parseUnicornStringContentOptions(raw json.RawMessage) (unicornStringContentOptions, error) {
  var options unicornStringContentOptions
  var patterns []ruleOptionMember
  if err := readRuleObject(optionsUnlessNull(raw), map[string]func(json.RawMessage) error{
    "patterns":  memberListOption(&patterns),
    "selectors": withoutNullEntries(selectorListOption(&options.selectors)),
  }); err != nil {
    return options, describeUnicornStringContentError(err)
  }
  // An error of a pattern names the pattern instead of the option around it.
  var err error
  options.patterns, err = parseUnicornStringContentPatterns(patterns)
  return options, err
}

func describeUnicornStringContentError(err error) error {
  const rule = "unicorn/string-content"
  refused := err.(*ruleOptionError)
  switch {
  case refused.unknown:
    return fmt.Errorf("%s options contain unknown key %q (want patterns, selectors)", rule, refused.name)
  case refused.name == "":
    return errors.New(rule + ` options must be a single object with "patterns" and/or "selectors"`)
  case refused.name == "patterns":
    return errors.New(rule + ` option "patterns" must be an object mapping regex patterns to replacements`)
  }
  return describeUniqueList(rule, `option "selectors"`, refused.cause)
}

// parseUnicornStringContentPatterns decodes the `patterns` object in JS
// property-enumeration order: canonical array-index keys ascending first,
// then string keys in insertion order (`Object.entries` semantics). Upstream
// applies the FIRST matching pattern per node, so ordering is behavior, not
// presentation.
func parseUnicornStringContentPatterns(members []ruleOptionMember) ([]unicornStringContentPattern, error) {
  patterns := make([]unicornStringContentPattern, 0, len(members))
  for _, member := range members {
    pattern, err := parseUnicornStringContentPattern(member.name, member.value)
    if err != nil {
      return nil, err
    }
    patterns = append(patterns, pattern)
  }
  return sortUnicornStringContentPatterns(patterns), nil
}

// parseUnicornStringContentPattern decodes one replacement entry: a bare
// string is shorthand for `{suggest}`; the object form carries the optional
// `fix`, `caseSensitive`, and `message` switches.
func parseUnicornStringContentPattern(match string, raw json.RawMessage) (unicornStringContentPattern, error) {
  pattern := unicornStringContentPattern{match: match, fix: true, caseSensitive: true}
  switch raw[0] {
  case '"':
    if err := textOption(&pattern.suggest)(raw); err != nil {
      return pattern, fmt.Errorf("unicorn/string-content pattern %q must be a replacement string: %w", match, err)
    }
  case '{':
    hasSuggest := false
    err := readRuleObjectInAnyCase(raw, map[string]func(json.RawMessage) error{
      "suggest": nullIsAbsent(func(raw json.RawMessage) error {
        hasSuggest = true
        return textOption(&pattern.suggest)(raw)
      }),
      "fix":           nullIsAbsent(booleanOption(&pattern.fix)),
      "caseSensitive": nullIsAbsent(booleanOption(&pattern.caseSensitive)),
      "message": nullIsAbsent(func(raw json.RawMessage) error {
        pattern.messageSet = true
        return textOption(&pattern.message)(raw)
      }),
    })
    if refused, isOption := err.(*ruleOptionError); isOption {
      subject := fmt.Sprintf("unicorn/string-content pattern %q", match)
      if refused.unknown {
        return pattern, fmt.Errorf("%s must contain only suggest, fix, caseSensitive, and message: json: unknown field %q", subject, refused.name)
      }
      return pattern, withDecoderCause(subject+" "+refused.Error(), refused.cause)
    }
    if !hasSuggest {
      return pattern, fmt.Errorf("unicorn/string-content pattern %q requires %q", match, "suggest")
    }
  default:
    return pattern, fmt.Errorf("unicorn/string-content pattern %q must be a replacement string or an object with %q", match, "suggest")
  }

  expression := match
  if !pattern.caseSensitive {
    expression = "(?i:" + expression + ")"
  }
  regex, err := regexp.Compile(expression)
  if err != nil {
    return pattern, fmt.Errorf("unicorn/string-content pattern %q must be a valid regular expression: %w", match, err)
  }
  pattern.regex = regex
  return pattern, nil
}

// sortUnicornStringContentPatterns applies JS property-enumeration order:
// canonical array-index keys ("0", "7", "42") are enumerated first in
// ascending numeric order, everything else keeps insertion order.
func sortUnicornStringContentPatterns(patterns []unicornStringContentPattern) []unicornStringContentPattern {
  integers := make([]unicornStringContentPattern, 0)
  others := make([]unicornStringContentPattern, 0, len(patterns))
  for _, pattern := range patterns {
    if _, ok := unicornStringContentArrayIndexKey(pattern.match); ok {
      integers = append(integers, pattern)
    } else {
      others = append(others, pattern)
    }
  }
  if len(integers) == 0 {
    return others
  }
  sort.SliceStable(integers, func(left, right int) bool {
    leftKey, _ := unicornStringContentArrayIndexKey(integers[left].match)
    rightKey, _ := unicornStringContentArrayIndexKey(integers[right].match)
    return leftKey < rightKey
  })
  return append(integers, others...)
}

// unicornStringContentArrayIndexKey reports whether `key` is a canonical
// ECMAScript array index (an unsigned decimal integer below 2^32-1 with no
// leading zeros), the class of property keys JS enumerates first.
func unicornStringContentArrayIndexKey(key string) (uint64, bool) {
  if key == "" || len(key) > 10 {
    return 0, false
  }
  if key[0] == '0' {
    if key == "0" {
      return 0, true
    }
    return 0, false
  }
  for index := 0; index < len(key); index++ {
    if key[index] < '0' || key[index] > '9' {
      return 0, false
    }
  }
  value, err := strconv.ParseUint(key, 10, 64)
  if err != nil || value > 4294967294 {
    return 0, false
  }
  return value, true
}

// collectUnicornStringContentTargets gathers the string-shaped nodes to
// check. Without selectors every string literal and template quasi is a
// target (upstream's `Literal` + `TemplateElement` listener); with selectors
// only selected nodes of those shapes are, each checked once even when
// multiple selectors reach it.
func collectUnicornStringContentTargets(ctx *Context, selectors []*astSelector) []*shimast.Node {
  targets := make([]*shimast.Node, 0)
  if len(selectors) == 0 {
    forEachFileNodeOf(ctx, unicornStringContentKinds, func(node *shimast.Node) {
      targets = append(targets, node)
    })
    return targets
  }
  seen := make(map[*shimast.Node]struct{})
  for _, selector := range selectors {
    for _, match := range matchASTSelector(ctx, selector) {
      if !isUnicornStringContentTarget(match) {
        continue
      }
      if _, duplicate := seen[match]; duplicate {
        continue
      }
      seen[match] = struct{}{}
      targets = append(targets, match)
    }
  }
  sort.SliceStable(targets, func(left, right int) bool {
    return targets[left].Pos() < targets[right].Pos()
  })
  return targets
}

// unicornStringContentKinds mirrors upstream's target node types: ESTree
// `Literal` (only string literals can carry a string value) and
// `TemplateElement` (TemplateHead/Middle/Tail plus the quasi of a
// no-substitution template).
var unicornStringContentKinds = []shimast.Kind{
  shimast.KindStringLiteral,
  shimast.KindNoSubstitutionTemplateLiteral,
  shimast.KindTemplateHead,
  shimast.KindTemplateMiddle,
  shimast.KindTemplateTail,
}

func isUnicornStringContentTarget(node *shimast.Node) bool {
  return node != nil && slices.Contains(unicornStringContentKinds, node.Kind)
}

func checkUnicornStringContentNode(
  ctx *Context,
  source string,
  node *shimast.Node,
  patterns []unicornStringContentPattern,
) {
  if node.Kind == shimast.KindStringLiteral {
    // Upstream matches string literals on the COOKED value and skips
    // empty strings (`if (!string) return`).
    value := stringLiteralText(node)
    if value == "" {
      return
    }
    replacement, ok := findUnicornStringContentReplacement(patterns, value)
    if !ok {
      return
    }
    fixed := replacement.regex.ReplaceAllLiteralString(value, replacement.suggest)
    reportUnicornStringContent(ctx, node, replacement, unicornStringContentLiteralEdits(source, node, fixed))
    return
  }

  // Template quasis match on their RAW text so escape spelling and
  // substitution boundaries stay untouched. Foreign-language tags are
  // exempt even when the quasi was reached through a configured selector.
  if unicornStringContentHasIgnoredTag(node) {
    return
  }
  innerPos, innerEnd, ok := unicornStringContentTemplateInnerRange(source, node)
  if !ok {
    return
  }
  // Matching and rewriting both run on the acorn-normalized raw text, so a
  // reported quasi that contained CRLF comes back LF-only after the fix,
  // exactly like upstream.
  raw := normalizeTemplateRaw(source[innerPos:innerEnd])
  if raw == "" {
    return
  }
  replacement, ok := findUnicornStringContentReplacement(patterns, raw)
  if !ok {
    return
  }
  fixed := replacement.regex.ReplaceAllLiteralString(raw, replacement.suggest)
  edits := []TextEdit{{Pos: innerPos, End: innerEnd, Text: unicornStringContentEscapeTemplateRaw(fixed)}}
  reportUnicornStringContent(ctx, node, replacement, edits)
}

// findUnicornStringContentReplacement returns the FIRST configured pattern
// whose regular expression matches, mirroring upstream's
// `replacements.find(({regex}) => regex.test(string))`.
func findUnicornStringContentReplacement(
  patterns []unicornStringContentPattern,
  subject string,
) (unicornStringContentPattern, bool) {
  for _, pattern := range patterns {
    if pattern.regex.MatchString(subject) {
      return pattern, true
    }
  }
  return unicornStringContentPattern{}, false
}

func reportUnicornStringContent(
  ctx *Context,
  node *shimast.Node,
  replacement unicornStringContentPattern,
  edits []TextEdit,
) {
  data := map[string]string{
    "match":   replacement.match,
    "suggest": replacement.suggest,
  }
  template := unicornStringContentDefaultMessage
  if replacement.messageSet {
    template = replacement.message
  }
  message := unicornStringContentInterpolate(template, data)
  if replacement.fix {
    ctx.ReportFix(node, message, edits...)
    return
  }
  title := unicornStringContentInterpolate(unicornStringContentSuggestionMessage, data)
  ctx.ReportSuggestion(node, message, title, edits...)
}

// unicornStringContentPlaceholderPattern mirrors ESLint's message-data
// interpolation syntax (`{{ term }}`).
var unicornStringContentPlaceholderPattern = regexp.MustCompile(`\{\{([^{}]+?)\}\}`)

func unicornStringContentInterpolate(template string, data map[string]string) string {
  return unicornStringContentPlaceholderPattern.ReplaceAllStringFunc(template, func(placeholder string) string {
    term := strings.TrimSpace(placeholder[2 : len(placeholder)-2])
    if value, ok := data[term]; ok {
      return value
    }
    return placeholder
  })
}

// unicornStringContentHasIgnoredTag reports whether a template quasi belongs
// to a tagged template whose tag is one of the ignored identifiers
// (gql/html/sql/svg) or a member expression on `styled`.
func unicornStringContentHasIgnoredTag(element *shimast.Node) bool {
  template := element
  switch element.Kind {
  case shimast.KindTemplateHead:
    template = element.Parent
  case shimast.KindTemplateMiddle, shimast.KindTemplateTail:
    if element.Parent == nil {
      return false
    }
    template = element.Parent.Parent
  }
  if template == nil || template.Parent == nil || template.Parent.Kind != shimast.KindTaggedTemplateExpression {
    return false
  }
  tagged := template.Parent.AsTaggedTemplateExpression()
  if tagged == nil || tagged.Template != template || tagged.Tag == nil {
    return false
  }
  tag := stripParens(tagged.Tag)
  if tag == nil {
    return false
  }
  if name := identifierText(tag); name != "" {
    _, ignored := unicornStringContentIgnoredIdentifierTags[name]
    return ignored
  }
  var object *shimast.Node
  switch tag.Kind {
  case shimast.KindPropertyAccessExpression:
    if access := tag.AsPropertyAccessExpression(); access != nil {
      object = access.Expression
    }
  case shimast.KindElementAccessExpression:
    if access := tag.AsElementAccessExpression(); access != nil {
      object = access.Expression
    }
  default:
    return false
  }
  if name := identifierText(stripParens(object)); name != "" {
    _, ignored := unicornStringContentIgnoredMemberObjects[name]
    return ignored
  }
  return false
}

// unicornStringContentTemplateInnerRange bounds the raw quasi payload of a
// template element: the text between the enclosing backtick / `${` / `}`
// delimiters. Mirrors upstream's `replaceTemplateElement` arithmetic
// (`[start + 1, end - (tail ? 1 : 2)]`).
func unicornStringContentTemplateInnerRange(source string, node *shimast.Node) (int, int, bool) {
  start := shimscanner.SkipTrivia(source, node.Pos())
  end := node.End()
  if start < 0 || end > len(source) || start >= end {
    return 0, 0, false
  }
  switch node.Kind {
  case shimast.KindNoSubstitutionTemplateLiteral:
    if start+2 > end || source[start] != '`' || source[end-1] != '`' {
      return 0, 0, false
    }
    return start + 1, end - 1, true
  case shimast.KindTemplateHead:
    if start+3 > end || source[start] != '`' || source[end-2:end] != "${" {
      return 0, 0, false
    }
    return start + 1, end - 2, true
  case shimast.KindTemplateMiddle:
    if start+3 > end || source[start] != '}' || source[end-2:end] != "${" {
      return 0, 0, false
    }
    return start + 1, end - 2, true
  case shimast.KindTemplateTail:
    if start+2 > end || source[start] != '}' || source[end-1] != '`' {
      return 0, 0, false
    }
    return start + 1, end - 1, true
  }
  return 0, 0, false
}

// unicornStringContentLiteralEdits rewrites a whole string literal with the
// replaced cooked value. JSX attribute strings cannot use backslash escapes,
// so the delimiter quote is encoded as an HTML entity (which JSX decodes)
// instead; everywhere else the value is re-escaped and re-quoted.
func unicornStringContentLiteralEdits(source string, node *shimast.Node, fixed string) []TextEdit {
  start := shimscanner.SkipTrivia(source, node.Pos())
  end := node.End()
  if start < 0 || end > len(source) || start >= end {
    return nil
  }
  quote := source[start]
  if quote != '\'' && quote != '"' {
    return nil
  }
  if node.Parent != nil && node.Parent.Kind == shimast.KindJsxAttribute {
    entity := "&#39;"
    if quote == '"' {
      entity = "&quot;"
    }
    // An ampersand of the value would start an entity of its own.
    text := strings.NewReplacer("&", "&amp;", string(quote), entity).Replace(fixed)
    return []TextEdit{{Pos: start, End: end, Text: string(quote) + text + string(quote)}}
  }
  return []TextEdit{{Pos: start, End: end, Text: escapeString(fixed, quote)}}
}

// unicornStringContentEscapeTemplateRaw ports upstream's
// escapeTemplateElementRaw: a backtick or `${`-starting dollar preceded by
// an even number of backslashes (i.e. not already escaped) gains one.
func unicornStringContentEscapeTemplateRaw(text string) string {
  var out strings.Builder
  out.Grow(len(text))
  backslashes := 0
  for index := 0; index < len(text); index++ {
    character := text[index]
    if character == '\\' {
      backslashes++
      out.WriteByte(character)
      continue
    }
    if backslashes%2 == 0 &&
      (character == '`' || character == '$' && index+1 < len(text) && text[index+1] == '{') {
      out.WriteByte('\\')
    }
    backslashes = 0
    out.WriteByte(character)
  }
  return out.String()
}

func init() {
  Register(unicornStringContent{})
}
