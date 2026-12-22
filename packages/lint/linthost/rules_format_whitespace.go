package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// formatWhitespace normalizes token gaps and file-level whitespace.
//
//  (a) trailing whitespace (spaces, tabs, `\r`) before a `\n` is
//      trimmed;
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
// of those literals from the file's sourceLayout and leaves every line whose
// newline falls strictly inside one.
type formatWhitespace struct{ optionsRule }

// formatWhitespaceOptions carries only the EOL setting; the rule needs
// it to synthesize the file's final newline. Indentation is irrelevant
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
  // contentEnd is where the last content line ends, or -1 before the first.
  // blankStart and extraStart are where the first and the second blank line
  // behind it begin, or -1. A blank run keeps only its first line.
  contentEnd, contentEOL := -1, -1
  blankStart, blankEOL, extraStart := -1, -1, -1
  for start, terminated := 0, true; terminated; {
    newline := strings.IndexByte(src[start:], '\n')
    terminated = newline >= 0
    lineEnd := len(src)
    if terminated {
      lineEnd = start + newline
    }
    end, eolStart, blank := whitespaceLine(src, start, lineEnd, terminated, eol, layout)
    switch {
    case !blank:
      if contentEnd < 0 {
        replace(0, start, "")
      } else {
        replace(contentEnd, contentEOL, "")
        if blankStart >= 0 {
          replace(blankStart, blankEOL, "")
        }
        if extraStart >= 0 {
          replace(extraStart, start, "")
        }
      }
      contentEnd, contentEOL = end, eolStart
      blankStart, extraStart = -1, -1
    case blankStart < 0:
      blankStart, blankEOL = start, eolStart
    case extraStart < 0:
      extraStart = start
    }
    start = lineEnd + 1
  }
  // Everything behind the last content, or a file without any, becomes one EOL.
  replace(max(contentEnd, 0), len(src), eol)
  return edits
}

// whitespaceLine classifies the line [start, lineEnd). It returns where the
// content ends, where the line terminator the rule keeps begins, and whether
// the line is blank.
//
// Under CRLF a '\r' before the '\n' is half of the terminator and stays. Under
// LF it is a leftover and goes with the trailing spaces.
func whitespaceLine(src string, start, lineEnd int, terminated bool, eol string, layout *sourceLayout) (contentEnd, eolStart int, blank bool) {
  trailing := " \t"
  if eol == "\n" {
    trailing = " \t\r"
  } else if terminated && lineEnd > start && src[lineEnd-1] == '\r' {
    lineEnd--
  }
  line := src[start:lineEnd]
  if terminated && insideRange(layout.templates, start+len(line)) {
    // The spaces and the blank lines are part of the literal.
    return lineEnd, lineEnd, false
  }
  if terminated && insideRange(layout.attributes, start+len(line)) {
    // So they are here, but the '\r' is no more than the terminator.
    if eol == "\n" {
      line = strings.TrimSuffix(line, "\r")
    }
    return start + len(line), lineEnd, false
  }
  line = strings.TrimRight(line, trailing)
  return start + len(line), lineEnd, line == ""
}

func init() {
  Register(formatWhitespace{})
}
