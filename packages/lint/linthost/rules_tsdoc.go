package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// tsdocSyntax validates the part of eslint-plugin-tsdoc's `tsdoc/syntax` rule
// that the source text decides: malformed top-level block tags and malformed or
// unclosed inline tags. jsdoc/check-tag-names judges the names of the tags and
// jsdoc/no-types their types.
type tsdocSyntax struct{}

func (tsdocSyntax) Name() string           { return "jsdoc/tsdoc-syntax" }
func (tsdocSyntax) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }

func (tsdocSyntax) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil {
    return
  }
  src := ctx.File.Text()
  for _, block := range jsdocBlocksOf(ctx) {
    checkTSDocBlockTags(ctx, src, block)
    checkTSDocInlineTags(ctx, src, block)
  }
}

func checkTSDocBlockTags(ctx *Context, src string, block jsdocBlock) {
  walkJSDocLines(src, block, func(start, end int, inCode bool) {
    if inCode || src[start] != '@' {
      return
    }
    if start+1 >= end || !isTSDocTagStart(src[start+1]) {
      ctx.ReportRange(start, min(end, start+2), "Malformed TSDoc block tag.")
    }
  })
}

func checkTSDocInlineTags(ctx *Context, src string, block jsdocBlock) {
  walkJSDocLines(src, block, func(start, end int, inCode bool) {
    if inCode {
      return
    }
    for i := start; i+1 < end; i++ {
      switch src[i] {
      case '\\':
        // An escaped character is text.
        i++
        continue
      case '`':
        // So is a code span. A backtick that opens none on this line is one
        // character of the text.
        if after := endOfMarkdownCode(src, block.bodyStart, i, end); after > i {
          i = after - 1
        }
        continue
      case '{':
      default:
        continue
      }
      if src[i+1] != '@' {
        continue
      }
      tagStart := i + 2
      if tagStart >= end || !isTSDocTagStart(src[tagStart]) {
        ctx.ReportRange(i, i+2, "Malformed TSDoc inline tag.")
        continue
      }
      tagEnd := tagStart + 1
      for tagEnd < end && isTSDocTagContinue(src[tagEnd]) {
        tagEnd++
      }
      // The tag may end on a later line, but not after another one begins.
      rest := src[tagEnd:block.bodyEnd]
      length := strings.IndexByte(rest, '}')
      if length < 0 || strings.Contains(rest[:length], "{@") {
        ctx.ReportRange(i, tagEnd, "Unclosed TSDoc inline tag.")
        i = tagEnd - 1
        continue
      }
      i = tagEnd + length
    }
  })
}

func isTSDocTagStart(b byte) bool {
  return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

func isTSDocTagContinue(b byte) bool {
  return isTSDocTagStart(b) || (b >= '0' && b <= '9') || b == '-'
}

func init() {
  Register(tsdocSyntax{})
}
