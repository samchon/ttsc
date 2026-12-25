package linthost

import (
  "strings"
  "unicode"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// formatBracketSpacing normalizes the inner padding of single-line brace
// pairs, mirroring Prettier's `bracketSpacing`:
//
//   - prefer true (Prettier default): one space just inside the braces,
//     `{ x: 1 }`, `{ a, b }`, `import { foo } from "m"`.
//   - prefer false: no inner space, `{x: 1}`, `{a, b}`, `import {foo}`.
//
// It applies to object literals, object binding patterns (destructuring),
// named imports/exports, type literals, mapped types, and import attributes,
// the brace kinds Prettier's bracketSpacing governs. Block, class, interface,
// enum, and module braces are NOT affected (their layout is owned by the
// indentation rules).
//
// The rule touches only a brace pair that opens and closes on the SAME
// line: a multi-line container's interior is the indentation rules' surface,
// and an empty `{}` has no interior to pad. It rewrites just the whitespace
// run immediately inside each brace, so it never disturbs the contents.
// Idempotent: a pair already in the preferred shape compares equal.
type formatBracketSpacing struct{ optionsRule }

type formatBracketSpacingOptions struct {
  Spacing *bool `json:"spacing"`
}

var formatBracketSpacingOptionsCache = newJSONOptionsCache[formatBracketSpacingOptions](nil)

func (formatBracketSpacing) Name() string   { return "format/bracket-spacing" }
func (formatBracketSpacing) IsFormat() bool { return true }

func (formatBracketSpacing) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindObjectLiteralExpression,
    shimast.KindObjectBindingPattern,
    shimast.KindNamedImports,
    shimast.KindNamedExports,
    shimast.KindTypeLiteral,
    shimast.KindMappedType,
    shimast.KindImportAttributes,
  }
}

func (formatBracketSpacing) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil || node == nil {
    return
  }
  opts, _ := formatBracketSpacingOptionsCache.getForContext(ctx)
  spacing := true
  if opts.Spacing != nil {
    spacing = *opts.Spacing
  }

  src := ctx.File.Text()
  start := shimscanner.SkipTrivia(src, node.Pos())
  end := node.End()
  if start < 0 || end <= start || end > len(src) {
    return
  }
  if src[end-1] != '}' {
    return
  }
  // ImportAttributes begins at `with` or `assert`, not at its opening brace.
  // Every other supported kind begins with `{`. A comment may stand between the
  // keyword and the brace.
  if src[start] != '{' {
    for start < end && isBraceContinuationIdentifierByte(src[start]) {
      start++
    }
    start = shimscanner.SkipTrivia(src, start)
    if start >= end || src[start] != '{' {
      return
    }
  }
  inner := src[start+1 : end-1]
  if len(inner) == 0 {
    return // empty `{}`, nothing to pad
  }
  // Multi-line: the interior belongs to the indentation rules.
  for _, character := range inner {
    if character == '\n' || character == '\r' || character == '\u2028' || character == '\u2029' {
      return
    }
  }
  // The runs at both ends are edited apart from each other. The text between
  // stays free, so a pair inside of this one is padded in the same pass (#2955).
  var edits []TextEdit
  if trimmed := trimBracketSpacingWhitespace(inner); trimmed == "" {
    // Only-whitespace interior (`{   }`) is treated as empty: collapse to the
    // canonical empty form rather than padding nothing.
    edits = append(edits, TextEdit{Pos: start + 1, End: end - 1})
  } else {
    pad := ""
    if spacing {
      pad = " "
    }
    head := len(inner) - len(strings.TrimLeftFunc(inner, isBracketSpacingWhitespace))
    tail := head + len(trimmed)
    if inner[:head] != pad {
      edits = append(edits, TextEdit{Pos: start + 1, End: start + 1 + head, Text: pad})
    }
    if inner[tail:] != pad {
      edits = append(edits, TextEdit{Pos: start + 1 + tail, End: end - 1, Text: pad})
    }
  }
  if len(edits) == 0 {
    return
  }
  ctx.ReportRangeFix(start+1, end-1, "Normalize brace spacing to match bracketSpacing.", edits...)
}

// Trim ECMAScript horizontal trivia after excluding every line terminator.
func trimBracketSpacingWhitespace(s string) string {
  return strings.TrimFunc(s, isBracketSpacingWhitespace)
}

func isBracketSpacingWhitespace(character rune) bool {
  return unicode.Is(unicode.Zs, character) || character == '\t' ||
    character == '\v' || character == '\f' || character == '\uFEFF'
}

func init() {
  Register(formatBracketSpacing{})
}
