package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// formatQuotes normalizes string-literal quote style. Mirrors
// prettier's `singleQuote` option:
//
//   - `prefer: "double"` (default) writes double quotes.
//   - `prefer: "single"` writes single quotes.
//
// The quote that needs fewer escapes comes first, and the preference only
// decides a tie: `"\""` becomes `'"'` under either preference.
//
// JSX attribute initializers (`<div className="foo" />`) are skipped on
// purpose. Prettier exposes a separate `jsxSingleQuote` option for that
// surface and never rewrites JSX attributes via `singleQuote`. Both quote
// delimiters are valid JSX; this rule does not own that separate option.
// Template literals, no-substitution
// template literals, and JSX text nodes use distinct AST kinds and are
// also intentionally out of scope.
type formatQuotes struct{ optionsRule }

// formatQuotesOptions mirrors `TtscLintRuleOptions.Quotes`. Prefer accepts
// `"double"` (the default, enforces double quotes) or `"single"` (enforces
// single quotes). Any other value is treated as the default.
type formatQuotesOptions struct {
  Prefer string `json:"prefer"`
}

var formatQuotesOptionsCache = newJSONOptionsCache[formatQuotesOptions](nil)

func (formatQuotes) Name() string   { return "format/quotes" }
func (formatQuotes) IsFormat() bool { return true }

func (formatQuotes) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindStringLiteral}
}

func (formatQuotes) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil || node == nil {
    return
  }
  // JSX attribute initializers parse as plain StringLiteral, but their
  // delimiter style belongs to jsxSingleQuote rather than singleQuote.
  if parent := node.Parent; parent != nil && parent.Kind == shimast.KindJsxAttribute {
    return
  }
  opts, _ := formatQuotesOptionsCache.getForContext(ctx)
  preferred := byte('"')
  if opts.Prefer == "single" {
    preferred = '\''
  }

  pos, end := tokenRange(ctx.File, node)
  if pos < 0 || end-pos < 2 {
    return
  }
  src := ctx.File.Text()
  quote, other, message := src[pos], byte('\''), "Strings must use single quotes."
  if quote == '\'' {
    other, message = '"', "Strings must use double quotes."
  }
  inner := src[pos+1 : end-1]
  escaped, needed := countQuoteEscapes(inner, quote, other)
  if needed > escaped || needed == escaped && quote == preferred {
    return
  }
  ctx.ReportRangeFix(pos, end, message, TextEdit{Pos: pos, End: end, Text: requote(inner, quote, other)})
}

// countQuoteEscapes returns how many escapes the text of a literal in quote
// spends on that quote, and how many it would need on other instead.
//
// The other quote reaches the value bare or behind a needless escape
// (`"a\'b"`). Both count, or such a literal would look like a tie, where
// Prettier keeps the quote that saves the escape.
func countQuoteEscapes(inner string, quote, other byte) (escaped, needed int) {
  for i := 0; i < len(inner); i++ {
    if inner[i] == '\\' && i+1 < len(inner) {
      i++
      if inner[i] == quote {
        escaped++
      }
    }
    if inner[i] == other {
      needed++
    }
  }
  return escaped, needed
}

// requote writes the text of a literal in quote as a literal in other. The
// quote loses its escape and a bare other gains one. Every other escape stays
// as it is written.
func requote(inner string, quote, other byte) string {
  var b strings.Builder
  b.Grow(len(inner) + 2)
  b.WriteByte(other)
  for i := 0; i < len(inner); i++ {
    if inner[i] == '\\' && i+1 < len(inner) {
      i++
      if inner[i] != quote {
        b.WriteByte('\\')
      }
    } else if inner[i] == other {
      b.WriteByte('\\')
    }
    b.WriteByte(inner[i])
  }
  b.WriteByte(other)
  return b.String()
}

func init() {
  Register(formatQuotes{})
}
