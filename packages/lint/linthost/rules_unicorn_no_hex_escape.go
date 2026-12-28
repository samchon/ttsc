// unicorn/no-hex-escape: `\xHH` escapes inside string and template
// literals are legal but they read worse than the equivalent
// `\u00HH` Unicode escape — there's only one way to write a Unicode
// escape, while a hex escape silently widens to a Unicode escape at
// runtime anyway. The rule nudges authors toward the Unicode form.
//
// AST-only: visit `KindStringLiteral`, `KindRegularExpressionLiteral`,
// `KindNoSubstitutionTemplateLiteral`, and the `KindTemplateHead`/`Middle`/`Tail` elements an interpolated
// template (or a template literal type) is built from, read each token's raw
// source text via `nodeText` (the parser already decodes escapes into the
// `.Text` value, so a normal accessor would see `©` instead of `\xA9`), and
// fire when the text carries an active `\xHH` escape. Tagged templates are
// skipped: their tag observes the raw text, where `\xA9` and `©` differ. The
// text of a JSX attribute has no escapes, so its `\xA9` is four characters.
// See `literal_escape_scan.go` for the parity and digit-width rules the scan
// enforces.
//
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-hex-escape.md
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornNoHexEscape struct{}

func (unicornNoHexEscape) Name() string { return "unicorn/no-hex-escape" }
func (unicornNoHexEscape) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindStringLiteral,
    shimast.KindRegularExpressionLiteral,
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindTemplateHead,
    shimast.KindTemplateMiddle,
    shimast.KindTemplateTail,
  }
}
func (unicornNoHexEscape) Check(ctx *Context, node *shimast.Node) {
  if isTaggedTemplateElement(node) || node.Parent.Kind == shimast.KindJsxAttribute {
    return
  }
  source := nodeText(ctx.File, node)
  if source == "" {
    return
  }
  if hasActiveLiteralEscape(source, unicornNoHexEscapeIsHex) {
    ctx.Report(node, "Prefer Unicode escapes (`\\uXXXX`) over hex escapes (`\\xHH`).")
  }
}

// unicornNoHexEscapeIsHex selects the `\xHH` form. The `\uHHHH` and
// `\u{HEX...}` forms are the shapes upstream rewrites *to*, so they pass.
func unicornNoHexEscapeIsHex(escape literalEscape) bool {
  return escape.Prefix == 'x'
}

func init() {
  Register(unicornNoHexEscape{})
}
