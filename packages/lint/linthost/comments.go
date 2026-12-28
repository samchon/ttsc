// What a comment says and which one stands last before a token, as several rules
// ask it. `comment_scan.go` finds the comments of a file.
package linthost

import (
  "regexp"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// commentInnerText strips the comment delimiters from a raw comment token
// and returns the interior verbatim — no trimming, no JSDoc `*` handling —
// matching ESLint's `comment.value`. Upstream matches the patterns of a user
// against this text, so an anchored one must not see the trimmed text of
// stripCommentDelimiters.
func commentInnerText(raw string) string {
  if strings.HasPrefix(raw, "//") {
    return raw[2:]
  }
  return strings.TrimSuffix(strings.TrimPrefix(raw, "/*"), "*/")
}

// stripCommentDelimiters removes `//` and `/* … */` syntax from `raw` and
// returns the trimmed inner text. Handles JSDoc-style `* ` prefix on the
// first content line.
func stripCommentDelimiters(raw string) string {
  switch {
  case strings.HasPrefix(raw, "//"):
    return strings.TrimSpace(raw[2:])
  case strings.HasPrefix(raw, "/*"):
    text := raw[2:]
    if strings.HasSuffix(text, "*/") {
      text = text[:len(text)-2]
    }
    text = strings.TrimSpace(text)
    if strings.HasPrefix(text, "*") {
      text = strings.TrimSpace(text[1:])
    }
    return text
  default:
    return strings.TrimSpace(raw)
  }
}

// lastCommentInTrivia scans the trivia-only region text[from:to) and
// returns the source range of the last comment token in it. The regions that
// rules inspect, such as the one between a clause end and the next case keyword
// or between a block's last token and its closing brace, contain only
// whitespace and comments, so a local scan is exact.
func lastCommentInTrivia(text string, from, to int) (pos, end int, ok bool) {
  i := from
  for i < to {
    switch {
    case text[i] == '/' && i+1 < to && text[i+1] == '/':
      start := i
      i += 2
      for i < to && text[i] != '\n' && text[i] != '\r' {
        i++
      }
      pos, end, ok = start, i, true
    case text[i] == '/' && i+1 < to && text[i+1] == '*':
      start := i
      i += 2
      for i < to {
        if text[i] == '*' && i+1 < to && text[i+1] == '/' {
          i += 2
          break
        }
        i++
      }
      pos, end, ok = start, i, true
    default:
      i++
    }
  }
  return pos, end, ok
}

// tsCommentJSWhitespace is the ECMAScript `\s` character class. The
// upstream regexes run under JavaScript semantics where `\s` covers the
// Unicode space separators and the BOM; Go's `\s` is ASCII-only, so the
// class is spelled out to keep the port byte-faithful.
const tsCommentJSWhitespace = `[\t\n\v\f\r \x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]`

var (
  // tsPragmaLineRegex matches the `@ts-check` / `@ts-nocheck` pragma form
  // against the FULL line-comment text (`//...`): two or three leading
  // slashes, optional whitespace, then the directive. Mirrors upstream's
  // singleLinePragmaRegEx applied to `'//' + comment.value`.
  tsPragmaLineRegex = regexp.MustCompile(`^///?` + tsCommentJSWhitespace + `*@ts-(?P<directive>check|nocheck)(?P<description>.*)$`)

  // tsDirectiveLineRegex matches `@ts-expect-error` / `@ts-ignore` against
  // a line comment's value (text after the opening `//`): any number of
  // extra slashes, optional whitespace, then the directive.
  tsDirectiveLineRegex = regexp.MustCompile(`^/*` + tsCommentJSWhitespace + `*@ts-(?P<directive>expect-error|ignore)(?P<description>.*)`)

  // tsDirectiveBlockRegex matches `@ts-expect-error` / `@ts-ignore`
  // against the last line of a block comment's value.
  tsDirectiveBlockRegex = regexp.MustCompile(`^` + tsCommentJSWhitespace + `*(?:/|\*)*` + tsCommentJSWhitespace + `*@ts-(?P<directive>expect-error|ignore)(?P<description>.*)`)

  // tsCommentLineBreakRegex splits block-comment values on the ECMAScript
  // line terminators (upstream LINEBREAK_MATCHER).
  tsCommentLineBreakRegex = regexp.MustCompile(`\r\n|[\r\n\x{2028}\x{2029}]`)
)

// tsCommentDirective is one recognized directive with the raw description
// text that follows it (untrimmed, exactly as the upstream regex captures
// it — descriptionFormat patterns match against this raw text).
type tsCommentDirective struct {
  directive   string // "check" | "nocheck" | "expect-error" | "ignore"
  description string
}

// findTsDirectiveInComment classifies one comment token. `raw` is the full
// comment text including delimiters. Returns nil when the comment carries
// no supported directive.
func findTsDirectiveInComment(kind shimast.Kind, raw string) *tsCommentDirective {
  if kind == shimast.KindSingleLineCommentTrivia {
    if match := tsPragmaLineRegex.FindStringSubmatch(raw); match != nil {
      return &tsCommentDirective{directive: match[1], description: match[2]}
    }
    if match := tsDirectiveLineRegex.FindStringSubmatch(raw[2:]); match != nil {
      return &tsCommentDirective{directive: match[1], description: match[2]}
    }
    return nil
  }
  // Block comment: only the last line can carry an effective directive,
  // matching the compiler's scanner (and the upstream rule).
  value := strings.TrimSuffix(raw[2:], "*/")
  lines := tsCommentLineBreakRegex.Split(value, -1)
  if match := tsDirectiveBlockRegex.FindStringSubmatch(lines[len(lines)-1]); match != nil {
    return &tsCommentDirective{directive: match[1], description: match[2]}
  }
  return nil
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
