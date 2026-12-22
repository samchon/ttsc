package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// formatWhitespace normalizes token gaps and file-level whitespace.
//
//  (a) trailing spaces and tabs are trimmed, and every line break becomes the
//      configured `endOfLine`;
//  (b) runs of two or more consecutive blank lines collapse to exactly
//      one blank line (Prettier keeps at most one);
//  (c) blank lines at the start of the file are removed;
//  (d) blank lines at the end of the file are removed and the file is
//      made to end with exactly one EOL.
//
// The rule emits targeted insert/delete TextEdits rather than a
// whole-file replacement. A whole-file replace would overlap the edits
// the structural format rules (`format/statement-split`,
// `format/indent`, `format/print-width`) produce on the same pass, and
// the applier rejects overlapping edits. Disjoint per-line edits compose
// with them cleanly.
//
// Literal safety: trailing spaces and blank lines inside a template literal
// or a JSX attribute value are part of the string. The rule reads the ranges
// of those literals from the file's sourceLayout and changes no more
// than the kind of line break where one falls strictly inside.
type formatWhitespace struct{ optionsRule }

// formatWhitespaceOptions carries only the EOL setting, which every line break
// of the file takes. Indentation is irrelevant
// here. JSON tag matches the `format` block key the config layer mirrors
// in (see `expandFormatBlock`).
type formatWhitespaceOptions struct {
  EndOfLine *string `json:"endOfLine"`
}

var formatWhitespaceOptionsCache = newJSONOptionsCache[formatWhitespaceOptions](nil)

func (formatWhitespace) Name() string   { return "format/whitespace" }
func (formatWhitespace) IsFormat() bool { return true }
func (formatWhitespace) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindSourceFile, shimast.KindBinaryExpression, shimast.KindForStatement,
    shimast.KindVariableDeclaration, shimast.KindParameter, shimast.KindPropertyDeclaration,
    shimast.KindPropertySignature, shimast.KindPropertyAssignment, shimast.KindBindingElement,
    shimast.KindEnumMember, shimast.KindTypeAliasDeclaration, shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression, shimast.KindMethodDeclaration, shimast.KindMethodSignature,
    shimast.KindArrowFunction, shimast.KindGetAccessor, shimast.KindCallSignature,
    shimast.KindConstructSignature, shimast.KindConditionalExpression,
    shimast.KindIfStatement, shimast.KindWhileStatement, shimast.KindForOfStatement,
    shimast.KindForInStatement, shimast.KindCallExpression, shimast.KindNewExpression,
  }
}

func (formatWhitespace) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil {
    return
  }
  if node != nil && node.Kind != shimast.KindSourceFile {
    normalizeSyntaxGaps(ctx, node)
    return
  }
  opts, _ := formatWhitespaceOptionsCache.getForContext(ctx)
  eol := "\n"
  if opts.EndOfLine != nil && *opts.EndOfLine == "crlf" {
    eol = "\r\n"
  }
  src := ctx.File.Text()
  if len(src) == 0 {
    return
  }
  edits := whitespaceEdits(src, eol, sourceLayoutOf(ctx))
  if len(edits) == 0 {
    return
  }
  ctx.ReportRangeFix(
    edits[0].Pos,
    edits[0].End,
    "Normalize file whitespace.",
    edits...,
  )
}

// whitespaceEdits computes the disjoint edits that realize operations (a)-(d),
// in source order, from one pass over the lines. What becomes of the space
// behind a content line, and of the blank lines after it, depends on whether
// more content follows, so the pass settles both when it reaches that content
// or the end of the file.
func whitespaceEdits(src, eol string, layout *sourceLayout) []TextEdit {
  var edits []TextEdit
  replace := func(pos, end int, text string) {
    // An edit that changes nothing would keep the cascade running forever.
    if src[pos:end] != text {
      edits = append(edits, TextEdit{Pos: pos, End: end, Text: text})
    }
  }
  // breakBehind leaves one line break of the configured kind behind the content
  // ending at pos. It replaces a CRLF whole, so that an insertion where the
  // content ends lands before the pair and not inside it.
  breakBehind := func(pos, next int) {
    if eol == "\n" {
      replace(pos, next-1, "")
    } else {
      replace(pos, next, eol)
    }
  }
  // contentEnd is where the last content line ends, or -1 before the first.
  // blankStart and extraStart are where the first and the second blank line
  // behind it begin, or -1. A blank run keeps only its first line.
  contentEnd, contentNext := -1, -1
  blankStart, blankNext, extraStart := -1, -1, -1
  for start, terminated := 0, true; terminated; {
    newline := strings.IndexByte(src[start:], '\n')
    terminated = newline >= 0
    lineEnd := len(src)
    if terminated {
      lineEnd = start + newline
    }
    next := lineEnd + 1
    end, blank := whitespaceLine(src, start, lineEnd, terminated, eol, layout)
    switch {
    case !blank:
      if contentEnd < 0 {
        replace(0, start, "")
      } else {
        breakBehind(contentEnd, contentNext)
        if blankStart >= 0 {
          breakBehind(blankStart, blankNext)
        }
        if extraStart >= 0 {
          replace(extraStart, start, "")
        }
      }
      contentEnd, contentNext = end, next
      blankStart, extraStart = -1, -1
    case blankStart < 0:
      blankStart, blankNext = start, next
    case extraStart < 0:
      extraStart = start
    }
    start = next
  }
  // Everything behind the last content, or a file without any, becomes one EOL.
  replace(max(contentEnd, 0), len(src), eol)
  return edits
}

// whitespaceLine returns where the content of the line [start, lineEnd) ends and
// whether the line is blank. The carriage return of a CRLF belongs to the line
// break, not to the content.
//
// The spaces and blank lines inside a literal are its content, but the kind of
// its line breaks is not: ECMAScript reads a CRLF in a template as a line feed.
// A carriage return before that CRLF is a break of its own. Under LF such a line
// stays as it is, because the next run would take the return for half a break.
func whitespaceLine(src string, start, lineEnd int, terminated bool, eol string, layout *sourceLayout) (contentEnd int, blank bool) {
  line := src[start:lineEnd]
  if terminated && (insideRange(layout.templates, lineEnd) || insideRange(layout.attributes, lineEnd)) {
    if strings.HasSuffix(line, "\r") && (eol == "\r\n" || !strings.HasSuffix(line, "\r\r")) {
      lineEnd--
    }
    return lineEnd, false
  }
  line = strings.TrimRight(line, " \t\r")
  return start + len(line), line == ""
}

func init() {
  Register(formatWhitespace{})
}
