package linthost

import (
  "sort"
  "strings"
  "unicode"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

type jsdocLintRule struct {
  name  string
  check func(*Context, string, parsedJSDocBlock)
  // typeScriptOnly keeps the rule out of JavaScript files.
  typeScriptOnly bool
}

type jsdocCheckTagNamesHintRule struct{}

type jsdocCheckTagNamesHintState struct{}

func (jsdocCheckTagNamesHintRule) Name() string { return "jsdoc/check-tag-names" }
func (jsdocCheckTagNamesHintRule) Check(ctx *publicrule.ProjectContext) {
  ctx.SetState(jsdocCheckTagNamesHintState{})
}
func (jsdocCheckTagNamesHintRule) AcceptsTtscLintOptions() bool { return false }
func (jsdocCheckTagNamesHintRule) NeedsTypeChecker() bool       { return false }
func (jsdocCheckTagNamesHintRule) Hints(ctx *publicrule.HintContext) []publicrule.Hint {
  if ctx == nil {
    return nil
  }
  if _, ok := ctx.State.(jsdocCheckTagNamesHintState); !ok {
    return nil
  }
  tags := make([]string, 0, len(knownJSDocTags))
  for tag := range knownJSDocTags {
    tags = append(tags, tag)
  }
  sort.Strings(tags)
  hints := make([]publicrule.Hint, 0, len(tags))
  for _, tag := range tags {
    hints = append(hints, publicrule.Hint{
      Insert: tag,
      Detail: jsdocTagHintDetail(tag),
      Trigger: publicrule.HintTrigger{
        Scope: publicrule.HintScopeJSDoc,
        After: "@",
      },
    })
  }
  return hints
}

func jsdocTagHintDetail(tag string) string {
  normalized := strings.ToLower(tag)
  if canonical, alias := jsdocTagSynonyms[normalized]; alias {
    return "alias for @" + canonical
  }
  if _, typed := jsdocTagsWithType[normalized]; typed {
    return "accepts a type"
  }
  if _, empty := emptyJSDocTags[normalized]; empty {
    return "no content"
  }
  return "JSDoc tag"
}

func (r jsdocLintRule) Name() string { return r.name }
func (r jsdocLintRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (r jsdocLintRule) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil || r.check == nil ||
    r.typeScriptOnly && !isTypeScriptSourceName(string(ctx.File.FileName())) {
    return
  }
  src := ctx.File.Text()
  for _, block := range parsedJSDocBlocksOf(ctx) {
    r.check(ctx, src, block)
  }
}

type parsedJSDocBlocksKey struct{}

// parsedJSDocBlocksOf returns the parsed JSDoc blocks of the file, which all
// jsdoc rules of one walk share. No rule may change them.
func parsedJSDocBlocksOf(ctx *Context) []parsedJSDocBlock {
  if cached, ok := ctx.fileValue(parsedJSDocBlocksKey{}); ok {
    return cached.([]parsedJSDocBlock)
  }
  src, blocks := ctx.File.Text(), jsdocBlocksOf(ctx)
  parsed := make([]parsedJSDocBlock, len(blocks))
  for i, block := range blocks {
    parsed[i] = parseJSDocBlock(src, block)
  }
  ctx.setFileValue(parsedJSDocBlocksKey{}, parsed)
  return parsed
}

type parsedJSDocBlock struct {
  block          jsdocBlock
  hasDescription bool
  tags           []parsedJSDocTag
}

type parsedJSDocTag struct {
  lowerName string
  tagStart  int
  tagEnd    int
  content   string
}

// knownJSDocTags holds the tags of JSDoc, TSDoc, TypeDoc and TypeScript as each
// spells them.
var knownJSDocTags = map[string]struct{}{
  "abstract":             {},
  "access":               {},
  "alias":                {},
  "alpha":                {},
  "arg":                  {},
  "argument":             {},
  "async":                {},
  "augments":             {},
  "author":               {},
  "beta":                 {},
  "borrows":              {},
  "callback":             {},
  "category":             {},
  "categoryDescription":  {},
  "class":                {},
  "classdesc":            {},
  "const":                {},
  "constant":             {},
  "constructor":          {},
  "constructs":           {},
  "copyright":            {},
  "decorator":            {},
  "default":              {},
  "defaultValue":         {},
  "deprecated":           {},
  "desc":                 {},
  "description":          {},
  "disableGroups":        {},
  "document":             {},
  "emits":                {},
  "enum":                 {},
  "event":                {},
  "eventProperty":        {},
  "example":              {},
  "exception":            {},
  "expand":               {},
  "expandType":           {},
  "experimental":         {},
  "exports":              {},
  "extends":              {},
  "external":             {},
  "file":                 {},
  "fileoverview":         {},
  "fires":                {},
  "func":                 {},
  "function":             {},
  "generator":            {},
  "global":               {},
  "group":                {},
  "groupDescription":     {},
  "hidden":               {},
  "hideCategories":       {},
  "hideGroups":           {},
  "hideconstructor":      {},
  "host":                 {},
  "ignore":               {},
  "implements":           {},
  "import":               {},
  "inheritDoc":           {},
  "inheritdoc":           {},
  "inline":               {},
  "inlineType":           {},
  "inner":                {},
  "instance":             {},
  "interface":            {},
  "internal":             {},
  "jsx":                  {},
  "jsxFrag":              {},
  "jsxImportSource":      {},
  "jsxRuntime":           {},
  "kind":                 {},
  "label":                {},
  "lends":                {},
  "license":              {},
  "link":                 {},
  "listens":              {},
  "member":               {},
  "memberof":             {},
  "mergeModuleWith":      {},
  "method":               {},
  "mixes":                {},
  "mixin":                {},
  "modifies":             {},
  "module":               {},
  "name":                 {},
  "namespace":            {},
  "overload":             {},
  "override":             {},
  "overview":             {},
  "package":              {},
  "packageDocumentation": {},
  "param":                {},
  "preventExpand":        {},
  "preventInline":        {},
  "primaryExport":        {},
  "private":              {},
  "privateRemarks":       {},
  "prop":                 {},
  "property":             {},
  "protected":            {},
  "public":               {},
  "readonly":             {},
  "remarks":              {},
  "requires":             {},
  "return":               {},
  "returns":              {},
  "satisfies":            {},
  "sealed":               {},
  "see":                  {},
  "showCategories":       {},
  "showGroups":           {},
  "since":                {},
  "sortStrategy":         {},
  "static":               {},
  "summary":              {},
  "template":             {},
  "this":                 {},
  "throws":               {},
  "todo":                 {},
  "tutorial":             {},
  "type":                 {},
  "typeParam":            {},
  "typedef":              {},
  "useDeclaredType":      {},
  "var":                  {},
  "variation":            {},
  "version":              {},
  "virtual":              {},
  "yield":                {},
  "yields":               {},
}

// knownJSDocTagNames holds the same tags in lower case, as a tag may be written
// in any letter case.
var knownJSDocTagNames = func() map[string]struct{} {
  names := make(map[string]struct{}, len(knownJSDocTags))
  for tag := range knownJSDocTags {
    names[strings.ToLower(tag)] = struct{}{}
  }
  return names
}()

var jsdocTagsWithType = map[string]struct{}{
  "arg":       {},
  "argument":  {},
  "callback":  {},
  "enum":      {},
  "exception": {},
  "param":     {},
  "prop":      {},
  "property":  {},
  "return":    {},
  "returns":   {},
  "throws":    {},
  "type":      {},
  "typedef":   {},
  "yield":     {},
  "yields":    {},
}

// jsdocTagsWithOptionalType are the other tags after which braces hold a type.
var jsdocTagsWithOptionalType = map[string]struct{}{
  "augments":   {},
  "class":      {},
  "const":      {},
  "constant":   {},
  "extends":    {},
  "implements": {},
  "member":     {},
  "module":     {},
  "namespace":  {},
  "private":    {},
  "protected":  {},
  "public":     {},
  "satisfies":  {},
  "template":   {},
  "this":       {},
  "var":        {},
}

var emptyJSDocTags = map[string]struct{}{
  "abstract":        {},
  "async":           {},
  "generator":       {},
  "global":          {},
  "hideconstructor": {},
  "ignore":          {},
  "inheritdoc":      {},
  "inner":           {},
  "instance":        {},
  "internal":        {},
  "overload":        {},
  "override":        {},
  "package":         {},
  "private":         {},
  "protected":       {},
  "public":          {},
  "readonly":        {},
  "static":          {},
  "virtual":         {},
}

func isTypeScriptSourceName(name string) bool {
  name = strings.ToLower(name)
  return strings.HasSuffix(name, ".ts") ||
    strings.HasSuffix(name, ".tsx") ||
    strings.HasSuffix(name, ".mts") ||
    strings.HasSuffix(name, ".cts")
}

func parseJSDocBlock(src string, block jsdocBlock) parsedJSDocBlock {
  parsed := parsedJSDocBlock{block: block}
  // The lines of the last tag. They are joined once the tag ends, because
  // appending each to the text so far copies a long text once per line (#2956).
  var lines []string
  addLine := func(line string) {
    line = strings.TrimRightFunc(line, unicode.IsSpace)
    if len(lines) == 0 {
      line = strings.TrimLeftFunc(line, unicode.IsSpace)
    }
    if line != "" {
      lines = append(lines, line)
    }
  }
  endTag := func() {
    if len(parsed.tags) != 0 {
      parsed.tags[len(parsed.tags)-1].content = strings.Join(lines, "\n")
      lines = lines[:0]
    }
  }
  walkJSDocLines(src, block, func(start, end int, inCode bool) {
    if !inCode && src[start] == '@' {
      tagEnd := start + 1
      for tagEnd < end && isJSDocTagNamePart(src[tagEnd]) {
        tagEnd++
      }
      if tagEnd > start+1 {
        endTag()
        parsed.tags = append(parsed.tags, parsedJSDocTag{
          lowerName: strings.ToLower(src[start+1 : tagEnd]),
          tagStart:  start,
          tagEnd:    tagEnd,
        })
        addLine(src[tagEnd:end])
      }
      return
    }
    if len(parsed.tags) == 0 {
      parsed.hasDescription = true
      return
    }
    addLine(src[start:end])
  })
  endTag()
  for _, tag := range parsed.tags {
    if (tag.lowerName == "description" || tag.lowerName == "desc") && tag.content != "" {
      parsed.hasDescription = true
    }
  }
  return parsed
}

// walkJSDocLines calls visit with the text of every line of a block that has
// any: from the first character after the indentation and its `*` to the last
// one. inCode tells the lines of a Markdown fence, whose text means nothing to
// JSDoc.
func walkJSDocLines(src string, block jsdocBlock, visit func(start, end int, inCode bool)) {
  codeEnd := block.bodyStart
  for lineStart := block.bodyStart; lineStart < block.bodyEnd; {
    lineEnd := block.bodyEnd
    if length := strings.IndexByte(src[lineStart:lineEnd], '\n'); length >= 0 {
      lineEnd = lineStart + length
    }
    start, end := jsdocLineText(src, lineStart, lineEnd, lineEnd == block.bodyEnd)
    inCode := lineStart < codeEnd
    if text := src[start:end]; !inCode && (strings.HasPrefix(text, "```") || strings.HasPrefix(text, "~~~")) {
      codeEnd = endOfMarkdownCode(src, block.bodyStart, start, block.bodyEnd)
      inCode = true
    }
    if start < end {
      visit(start, end, inCode)
    }
    lineStart = lineEnd + 1
  }
}

// jsdocLineText returns the span of a line's text. The asterisks before the
// slash that ends the comment are not part of its last line.
func jsdocLineText(src string, start, end int, last bool) (int, int) {
  const space = " \t\r"
  skip := func() {
    for start < end && strings.IndexByte(space, src[start]) >= 0 {
      start++
    }
  }
  skip()
  if start < end && src[start] == '*' {
    start++
    skip()
  }
  text := strings.TrimRight(src[start:end], space)
  if last {
    open := strings.TrimRight(text, "*")
    if trimmed := strings.TrimRight(open, space); open == "" || trimmed != open {
      text = trimmed
    }
  }
  return start, start + len(text)
}

func isJSDocTagNamePart(b byte) bool {
  return isJSDocTagByte(b) ||
    (b >= '0' && b <= '9') ||
    b == '-' ||
    b == '_'
}

func jsdocLeadingType(text string) (string, string) {
  rest := strings.TrimLeft(text, " \t")
  if !strings.HasPrefix(rest, "{") {
    return "", rest
  }
  depth := 0
  for i := 0; i < len(rest); i++ {
    switch rest[i] {
    case '{':
      depth++
    case '}':
      depth--
      if depth == 0 {
        return strings.TrimSpace(rest[1:i]), strings.TrimLeft(rest[i+1:], " \t")
      }
    }
  }
  return "", rest
}

func jsdocNameAndDescription(text string) (string, string) {
  _, rest := jsdocLeadingType(text)
  rest = strings.TrimSpace(rest)
  if rest == "" || strings.HasPrefix(rest, "-") {
    return "", strings.TrimSpace(strings.TrimPrefix(rest, "-"))
  }
  name := rest[:jsdocNameLength(rest)]
  desc := strings.TrimSpace(rest[len(name):])
  desc = strings.TrimSpace(strings.TrimPrefix(desc, "-"))
  return name, desc
}

// jsdocNameLength returns the length of the name that text starts with. An
// optional name such as `[separator = ", "]` ends at its closing bracket, any
// other one at the first white space.
func jsdocNameLength(text string) int {
  if text[0] == '[' {
    depth := 0
    for i := 0; i < len(text); i++ {
      switch text[i] {
      case '[':
        depth++
      case ']':
        depth--
        if depth == 0 {
          return i + 1
        }
      case '"', '\'', '`':
        if length := strings.IndexByte(text[i+1:], text[i]); length >= 0 {
          i += length + 1
        }
      }
    }
  }
  if length := strings.IndexAny(text, " \t\r\n"); length >= 0 {
    return length
  }
  return len(text)
}

func jsdocDescriptionAfterType(text string) string {
  _, rest := jsdocLeadingType(text)
  rest = strings.TrimSpace(rest)
  rest = strings.TrimSpace(strings.TrimPrefix(rest, "-"))
  return rest
}

// jsdocTagType returns the type between the braces after a tag that takes one,
// or "". A brace that starts with `@` is an inline tag.
func jsdocTagType(tag parsedJSDocTag) string {
  if _, ok := jsdocTagsWithType[tag.lowerName]; !ok {
    if _, ok := jsdocTagsWithOptionalType[tag.lowerName]; !ok {
      return ""
    }
  }
  typ, _ := jsdocLeadingType(tag.content)
  if strings.HasPrefix(typ, "@") {
    return ""
  }
  return typ
}

// jsdocTypeNames reports whether typ names the type name. Strings, the names of
// properties and parameters, and the members of a namespace are not types.
func jsdocTypeNames(typ, name string) bool {
  previous := byte('{')
  for i := 0; i < len(typ); {
    ch := typ[i]
    switch {
    case ch == '"' || ch == '\'' || ch == '`':
      if length := strings.IndexByte(typ[i+1:], ch); length >= 0 {
        i += length + 1
      }
      i++
    case isJSDocTypeNamePart(ch):
      start := i
      for i < len(typ) && isJSDocTypeNamePart(typ[i]) {
        i++
      }
      if typ[start:i] == name && !isJSDocMemberName(typ[:start], typ[i:], previous) {
        return true
      }
    default:
      i++
    }
    if strings.IndexByte(" \t\r\n", ch) < 0 {
      previous = ch
    }
  }
  return false
}

func isJSDocTypeNamePart(ch byte) bool {
  return isIdentifierPart(ch) || ch >= 0x80
}

// isJSDocMemberName reports whether the word between before and after names a
// member. previous is the last character of before that is no white space.
func isJSDocMemberName(before, after string, previous byte) bool {
  if previous == '.' && !strings.HasSuffix(strings.TrimRight(before, " \t\r\n"), "...") {
    return true
  }
  after = strings.TrimLeft(after, " \t\r\n")
  after = strings.TrimLeft(strings.TrimPrefix(after, "?"), " \t\r\n")
  return strings.HasPrefix(after, ":") && strings.IndexByte("{([,;", previous) >= 0
}

// jsdocTypeHasWildcard reports whether typ holds `*`, the JSDoc spelling of
// `any`, outside of a string.
func jsdocTypeHasWildcard(typ string) bool {
  for i := 0; i < len(typ); i++ {
    switch typ[i] {
    case '*':
      return true
    case '"', '\'', '`':
      if length := strings.IndexByte(typ[i+1:], typ[i]); length >= 0 {
        i += length + 1
      }
    }
  }
  return false
}

// jsdocTypeIsVoid reports whether typ stands for no value: `void`, `undefined`,
// a promise of one, or a union of them.
func jsdocTypeIsVoid(typ string) bool {
  typ = strings.Join(strings.Fields(typ), "")
  start, depth := 0, 0
  for i := 0; i <= len(typ); i++ {
    if i < len(typ) {
      switch typ[i] {
      case '<', '(':
        depth++
      case '>', ')':
        depth--
      }
      if typ[i] != '|' || depth != 0 {
        continue
      }
    }
    part := typ[start:i]
    start = i + 1
    if part == "void" || part == "undefined" {
      continue
    }
    inner, wrapped := strings.CutPrefix(part, "Promise<")
    closing := ">"
    if !wrapped {
      inner, wrapped = strings.CutPrefix(part, "(")
      closing = ")"
    }
    if !wrapped || !strings.HasSuffix(inner, closing) || !jsdocTypeIsVoid(strings.TrimSuffix(inner, closing)) {
      return false
    }
  }
  return true
}

func checkJSDocTagNames(ctx *Context, _ string, block parsedJSDocBlock) {
  for _, tag := range block.tags {
    if _, ok := knownJSDocTagNames[tag.lowerName]; !ok {
      ctx.ReportRange(tag.tagStart, tag.tagEnd, "Unknown JSDoc tag.")
    }
  }
}

func checkJSDocRequireParamName(ctx *Context, _ string, block parsedJSDocBlock) {
  for _, tag := range block.tags {
    if tag.lowerName != "param" && tag.lowerName != "arg" && tag.lowerName != "argument" {
      continue
    }
    name, _ := jsdocNameAndDescription(tag.content)
    if name == "" {
      ctx.ReportRange(tag.tagStart, tag.tagEnd, "JSDoc @param tags must include a parameter name.")
    }
  }
}

func checkJSDocRequireParamDescription(ctx *Context, _ string, block parsedJSDocBlock) {
  for _, tag := range block.tags {
    if tag.lowerName != "param" && tag.lowerName != "arg" && tag.lowerName != "argument" {
      continue
    }
    name, desc := jsdocNameAndDescription(tag.content)
    if name != "" && desc == "" {
      ctx.ReportRange(tag.tagStart, tag.tagEnd, "JSDoc @param tags must include a description.")
    }
  }
}

func checkJSDocRequirePropertyName(ctx *Context, _ string, block parsedJSDocBlock) {
  for _, tag := range block.tags {
    if tag.lowerName != "property" && tag.lowerName != "prop" {
      continue
    }
    name, _ := jsdocNameAndDescription(tag.content)
    if name == "" {
      ctx.ReportRange(tag.tagStart, tag.tagEnd, "JSDoc @property tags must include a property name.")
    }
  }
}

func checkJSDocRequirePropertyDescription(ctx *Context, _ string, block parsedJSDocBlock) {
  for _, tag := range block.tags {
    if tag.lowerName != "property" && tag.lowerName != "prop" {
      continue
    }
    name, desc := jsdocNameAndDescription(tag.content)
    if name != "" && desc == "" {
      ctx.ReportRange(tag.tagStart, tag.tagEnd, "JSDoc @property tags must include a description.")
    }
  }
}

func checkJSDocRequireReturnsDescription(ctx *Context, _ string, block parsedJSDocBlock) {
  for _, tag := range block.tags {
    if tag.lowerName != "returns" && tag.lowerName != "return" {
      continue
    }
    if jsdocDescriptionAfterType(tag.content) == "" && !jsdocTypeIsVoid(jsdocTagType(tag)) {
      ctx.ReportRange(tag.tagStart, tag.tagEnd, "JSDoc @returns tags must include a description.")
    }
  }
}

func checkJSDocRequireDescription(ctx *Context, _ string, block parsedJSDocBlock) {
  if block.hasDescription {
    return
  }
  for _, tag := range block.tags {
    switch tag.lowerName {
    // The description is the one of the declaration it inherits from.
    case "inheritdoc":
      return
    // The block speaks to the compiler and documents nothing.
    case "type", "satisfies", "import", "jsx", "jsxfrag", "jsximportsource", "jsxruntime":
      return
    }
  }
  ctx.ReportRange(block.block.start, block.block.start+3, "JSDoc blocks must include a description.")
}

func checkJSDocNoTypes(ctx *Context, _ string, block parsedJSDocBlock) {
  for _, tag := range block.tags {
    if _, ok := jsdocTagsWithType[tag.lowerName]; !ok {
      continue
    }
    // No signature tells what a function throws.
    if tag.lowerName == "throws" || tag.lowerName == "exception" {
      continue
    }
    if jsdocTagType(tag) != "" {
      ctx.ReportRange(tag.tagStart, tag.tagEnd, "Do not duplicate TypeScript types inside JSDoc tags.")
    }
  }
}

func checkJSDocRejectAnyType(ctx *Context, _ string, block parsedJSDocBlock) {
  for _, tag := range block.tags {
    if typ := jsdocTagType(tag); jsdocTypeHasWildcard(typ) || jsdocTypeNames(typ, "any") {
      ctx.ReportRange(tag.tagStart, tag.tagEnd, "Do not use any in JSDoc types.")
    }
  }
}

func checkJSDocRejectFunctionType(ctx *Context, _ string, block parsedJSDocBlock) {
  for _, tag := range block.tags {
    if jsdocTypeNames(jsdocTagType(tag), "Function") {
      ctx.ReportRange(tag.tagStart, tag.tagEnd, "Do not use the unsafe Function type in JSDoc.")
    }
  }
}

func checkJSDocCheckValues(ctx *Context, _ string, block parsedJSDocBlock) {
  for _, tag := range block.tags {
    if tag.lowerName != "access" {
      continue
    }
    switch tag.content {
    case "public", "protected", "private", "package":
    default:
      ctx.ReportRange(tag.tagStart, tag.tagEnd, "JSDoc @access must be public, protected, private, or package.")
    }
  }
}

func checkJSDocEmptyTags(ctx *Context, _ string, block parsedJSDocBlock) {
  for _, tag := range block.tags {
    if _, ok := emptyJSDocTags[tag.lowerName]; !ok {
      continue
    }
    if tag.content != "" {
      ctx.ReportRange(tag.tagStart, tag.tagEnd, "This JSDoc tag must not have content.")
    }
  }
}

func init() {
  Register(jsdocLintRule{name: "jsdoc/check-tag-names", check: checkJSDocTagNames})
  registerBuiltInProjectCompanion(jsdocCheckTagNamesHintRule{})
  Register(jsdocLintRule{name: "jsdoc/check-values", check: checkJSDocCheckValues})
  Register(jsdocLintRule{name: "jsdoc/empty-tags", check: checkJSDocEmptyTags})
  // The braces of a JavaScript file are the only place of its types.
  Register(jsdocLintRule{name: "jsdoc/no-types", check: checkJSDocNoTypes, typeScriptOnly: true})
  Register(jsdocLintRule{name: "jsdoc/reject-any-type", check: checkJSDocRejectAnyType})
  Register(jsdocLintRule{name: "jsdoc/reject-function-type", check: checkJSDocRejectFunctionType})
  Register(jsdocLintRule{name: "jsdoc/require-description", check: checkJSDocRequireDescription})
  Register(jsdocLintRule{name: "jsdoc/require-param-description", check: checkJSDocRequireParamDescription})
  Register(jsdocLintRule{name: "jsdoc/require-param-name", check: checkJSDocRequireParamName})
  Register(jsdocLintRule{name: "jsdoc/require-property-description", check: checkJSDocRequirePropertyDescription})
  Register(jsdocLintRule{name: "jsdoc/require-property-name", check: checkJSDocRequirePropertyName})
  Register(jsdocLintRule{name: "jsdoc/require-returns-description", check: checkJSDocRequireReturnsDescription})
}
