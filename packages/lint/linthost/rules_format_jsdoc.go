package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// formatJsdoc rewrites JSDoc blocks toward the prettier-plugin-jsdoc
// canonical shape. The MVP implementation handles tag-synonym
// normalization; future passes will fold in tag sorting, @param column
// alignment, and description wrapping under the same rule name so
// projects pick up new behaviors by upgrading rather than by enabling
// additional rules. The synonym table covers the same names
// prettier-plugin-jsdoc documents:
//
//   - @return        →  @returns
//   - @arg, @argument →  @param
//   - @desc          →  @description
//   - @virtual       →  @abstract
//   - @func, @method →  @function
//
// JSDoc tags only fire when the `@` is at the start of a JSDoc line,
// preceded by `*`, whitespace, or a newline, and its name ends at whitespace,
// at `{` or with the comment. Inline `@foo` references in prose text and
// Markdown code are left alone. The rule scans source bytes directly inside
// `/** ... */` blocks; it deliberately avoids relying on the JSDoc AST
// because comment attachment is a moving target across TypeScript
// versions.
type formatJSDoc struct{ optionsRule }

// formatJSDocOptions mirrors `TtscLintRuleOptions.JSDoc`. The
// `tagSynonyms` map layers on top of the built-in synonym table so
// projects can add custom aliases without losing the defaults.
type formatJSDocOptions struct {
  TagSynonyms map[string]string `json:"tagSynonyms"`
  SortTags    bool              `json:"sortTags"`
}

var formatJSDocOptionsCache = newJSONOptionsCache[formatJSDocOptions](nil)

func (formatJSDoc) Name() string   { return "format/jsdoc" }
func (formatJSDoc) IsFormat() bool { return true }
func (formatJSDoc) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

var jsdocTagSynonyms = map[string]string{
  "return":   "returns",
  "arg":      "param",
  "argument": "param",
  "desc":     "description",
  "virtual":  "abstract",
  "func":     "function",
  "method":   "function",
}

func (formatJSDoc) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil {
    return
  }
  opts, _ := formatJSDocOptionsCache.getForContext(ctx)
  synonyms := jsdocTagSynonyms
  if len(opts.TagSynonyms) > 0 {
    synonyms = make(map[string]string, len(jsdocTagSynonyms)+len(opts.TagSynonyms))
    for k, v := range jsdocTagSynonyms {
      synonyms[k] = v
    }
    for k, v := range opts.TagSynonyms {
      // Reject empty canonicals or canonicals carrying non-identifier
      // bytes, the fixer would otherwise emit malformed JSDoc like
      // `@` or `@my tag`. Silently dropping the bad entry is the right
      // failure mode: the rule already runs on every file in a project
      // and a single typo'd entry should not poison every block.
      if v == "" || !isValidJSDocTagName(v) {
        continue
      }
      synonyms[k] = v
    }
    // The project's choice of a name also drops the built-in synonym that
    // would rename it back.
    for k, v := range jsdocTagSynonyms {
      if synonyms[k] == v && jsdocTagLeadsTo(v, k, synonyms) {
        delete(synonyms, k)
      }
    }
  }
  src := ctx.File.Text()
  for _, block := range jsdocBlocksOf(ctx) {
    rewriteJSDocTags(ctx, src, block, synonyms)
  }
  // `sortTags` is reserved for a follow-up that pulls in the
  // prettier-plugin-jsdoc canonical order. The flag is parsed today so
  // the type surface freezes, but the implementation lands in a future
  // pass, projects that opt in get a no-op until then.
  _ = opts.SortTags
}

// jsdocBlock captures one `/** ... */` block's byte span. `bodyStart`
// excludes the leading `/**`, `bodyEnd` excludes the trailing `*/`.
type jsdocBlock struct {
  start, end         int
  bodyStart, bodyEnd int
}

type jsdocBlocksKey struct{}

// jsdocBlocksOf returns the file's JSDoc blocks, which every rule of one walk
// shares. The walk's memo holds them rather than the resident AST cache: that
// cache already keeps these rules' findings, so nothing would read them again.
func jsdocBlocksOf(ctx *Context) []jsdocBlock {
  if cached, ok := ctx.fileValue(jsdocBlocksKey{}); ok {
    return cached.([]jsdocBlock)
  }
  blocks := findJSDocBlocks(ctx.File)
  ctx.setFileValue(jsdocBlocksKey{}, blocks)
  return blocks
}

// findJSDocBlocks enumerates JSDoc blocks from the comments the parser proves
// real. The bytes `/**` also occur in strings, templates, JSX text and regular
// expressions, where rewriting a "tag" would change what the program says, and
// a scanner without the parser's context cannot tell where those tokens end.
func findJSDocBlocks(file *shimast.SourceFile) []jsdocBlock {
  src := file.Text()
  if !strings.Contains(src, "/**") {
    return nil
  }
  var out []jsdocBlock
  forEachCommentToken(file, func(kind shimast.Kind, start, end int) {
    // Five bytes are the shortest block, `/***/`; `/**/` is an empty comment.
    if kind != shimast.KindMultiLineCommentTrivia || end-start < 5 || src[start+2] != '*' {
      return
    }
    out = append(out, jsdocBlock{
      start:     start,
      end:       end,
      bodyStart: start + 3,
      bodyEnd:   end - 2,
    })
  })
  return out
}

// rewriteJSDocTags scans one JSDoc block and emits a fix for each tag that has
// a canonical synonym. Tags preceded by a byte other than `*`, whitespace, or a
// newline are treated as inline `@foo` references (not top-level tags) and are
// left alone. So are Markdown code, a longer name that starts like a synonym,
// and the body of an `@example`, which ends at the next tag that leads a line.
func rewriteJSDocTags(ctx *Context, src string, block jsdocBlock, synonyms map[string]string) {
  example := false
  for i := block.bodyStart; i < block.bodyEnd; i++ {
    if src[i] == '`' || src[i] == '~' {
      i = endOfMarkdownCode(src, block.bodyStart, i, block.bodyEnd) - 1
      continue
    }
    if src[i] != '@' || !strings.ContainsRune(" \t\r\n*", rune(src[i-1])) {
      continue
    }
    if example && !leadsJSDocLine(src, block.bodyStart, i) {
      continue
    }
    tagStart := i + 1
    tagEnd := tagStart
    for tagEnd < block.bodyEnd && isJSDocTagByte(src[tagEnd]) {
      tagEnd++
    }
    if tagEnd == tagStart {
      continue
    }
    tag := src[tagStart:tagEnd]
    canonical := tag
    if tagEnd == block.bodyEnd || strings.ContainsRune(" \t\r\n{", rune(src[tagEnd])) {
      canonical = canonicalJSDocTag(tag, synonyms)
    }
    example = canonical == "example"
    if canonical != tag {
      ctx.ReportRangeFix(
        tagStart-1,
        tagEnd,
        "JSDoc tag should use the canonical name.",
        TextEdit{Pos: tagStart, End: tagEnd, Text: canonical},
      )
    }
    i = tagEnd - 1
  }
}

// canonicalJSDocTag follows the synonyms of `tag` to the last name. Names that
// lead in a circle have no last one, so such a tag stays as it is.
func canonicalJSDocTag(tag string, synonyms map[string]string) string {
  name := tag
  for range len(synonyms) + 1 {
    next, ok := synonyms[name]
    if !ok || next == name {
      return name
    }
    name = next
  }
  return tag
}

// jsdocTagLeadsTo reports whether the synonyms of `from` arrive at `to`.
func jsdocTagLeadsTo(from, to string, synonyms map[string]string) bool {
  for range len(synonyms) {
    next, ok := synonyms[from]
    if !ok || next == from {
      return false
    }
    if next == to {
      return true
    }
    from = next
  }
  return false
}

// leadsJSDocLine reports whether only white space and `*` stand between `pos`
// and the start of its line in a block whose body starts at `bodyStart`.
func leadsJSDocLine(src string, bodyStart, pos int) bool {
  lead := strings.TrimRight(src[bodyStart:pos], " \t*")
  return lead == "" || strings.HasSuffix(lead, "\n")
}

// endOfMarkdownCode returns the end of the code that the run of backticks or
// tildes at `start` opens, or of the run when it opens none.
//
// Three or more that lead a line open a fence, unless more backticks follow
// theirs on that line. A run at least as long that leads a line closes it, and
// an open fence reaches `end`. Other backticks open a span, which a run of the
// same length closes. Other tildes are plain text.
func endOfMarkdownCode(src string, bodyStart, start, end int) int {
  mark := src[start]
  runEnd := func(i int) int {
    for i < end && src[i] == mark {
      i++
    }
    return i
  }
  open := runEnd(start)
  length := open - start
  fence := length >= 3 && leadsJSDocLine(src, bodyStart, start)
  if mark == '`' {
    info, _, _ := strings.Cut(src[open:end], "\n")
    fence = fence && !strings.Contains(info, "`")
  } else if !fence {
    return open
  }
  for i := open; i < end; i++ {
    if src[i] != mark {
      continue
    }
    after := runEnd(i)
    if fence && after-i >= length && leadsJSDocLine(src, bodyStart, i) || !fence && after-i == length {
      return after
    }
    i = after
  }
  if fence {
    return end
  }
  return open
}

// isJSDocTagByte reports whether `b` is an ASCII letter that may appear in a
// JSDoc tag name. Tags are purely alphabetic: digits, hyphens, and underscores
// terminate a tag name.
func isJSDocTagByte(b byte) bool {
  return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

// isValidJSDocTagName reports whether `name` is a non-empty sequence of
// JSDoc tag bytes (ASCII letters). The rule rejects user-supplied
// canonical names that fall outside this shape so the fix output stays
// well-formed.
func isValidJSDocTagName(name string) bool {
  if name == "" {
    return false
  }
  for i := 0; i < len(name); i++ {
    if !isJSDocTagByte(name[i]) {
      return false
    }
  }
  return true
}

func init() {
  Register(formatJSDoc{})
}
