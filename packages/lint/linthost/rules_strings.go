package linthost

import (
  "regexp"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// noTemplateCurlyInString: a regular string contains `${...}`. The
// developer probably meant a template literal.
// https://eslint.org/docs/latest/rules/no-template-curly-in-string
type noTemplateCurlyInString struct{}

func (noTemplateCurlyInString) Name() string { return "no-template-curly-in-string" }
func (noTemplateCurlyInString) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindStringLiteral}
}
func (noTemplateCurlyInString) Check(ctx *Context, node *shimast.Node) {
  text := stringLiteralText(node)
  if hasTemplatePlaceholder(text) {
    ctx.Report(node, "Unexpected template string expression in regular string.")
  }
}

// hasTemplatePlaceholder reports whether `text` contains a `${...}`
// sequence with a non-empty body. A lone `${` with no closing brace, and an
// empty `${}`, are not flagged.
func hasTemplatePlaceholder(text string) bool {
  return templatePlaceholderPattern.MatchString(text)
}

// templatePlaceholderPattern is ESLint's no-template-curly-in-string pattern:
// `${`, at least one character that is not `}`, then `}`. An empty `${}` is
// therefore not a placeholder.
var templatePlaceholderPattern = regexp.MustCompile(`\$\{[^}]+\}`)

// noMultiStr: `"line one \\n line two"` style backslash continuations.
// TS strips them silently and the result is rarely what the author meant.
// https://eslint.org/docs/latest/rules/no-multi-str
type noMultiStr struct{}

func (noMultiStr) Name() string           { return "no-multi-str" }
func (noMultiStr) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindStringLiteral} }
func (noMultiStr) Check(ctx *Context, node *shimast.Node) {
  // A JSX attribute string has no escapes, so its backslash continues nothing.
  if node.Parent != nil && node.Parent.Kind == shimast.KindJsxAttribute {
    return
  }
  src := nodeText(ctx.File, node)
  // Look for `\` immediately before a newline in the *raw* source text.
  if hasBackslashLineContinuation(src) {
    ctx.Report(node, "Multiline support is limited to comments.")
  }
}

// hasBackslashLineContinuation reports whether `src` contains a backslash
// immediately followed by a newline (`\n` or `\r`), which is the raw-source
// signature of a backslash line-continuation inside a string literal.
func hasBackslashLineContinuation(src string) bool {
  for i := 0; i < len(src)-1; i++ {
    if src[i] == '\\' {
      next := src[i+1]
      if next == '\n' || next == '\r' {
        return true
      }
    }
  }
  return false
}

// noUselessConcat: `"a" + "b"` of two literals on one line. A string split over
// lines for its length keeps the operator, as in ESLint. In a longer chain the
// operands beside each `+` decide.
// https://eslint.org/docs/latest/rules/no-useless-concat
type noUselessConcat struct{}

func (noUselessConcat) Name() string           { return "no-useless-concat" }
func (noUselessConcat) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindBinaryExpression} }
func (noUselessConcat) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil || expr.OperatorToken.Kind != shimast.KindPlusToken {
    return
  }
  left := noUselessConcatOperand(expr.Left, func(chain *shimast.BinaryExpression) *shimast.Node { return chain.Right })
  right := noUselessConcatOperand(expr.Right, func(chain *shimast.BinaryExpression) *shimast.Node { return chain.Left })
  if left == nil || right == nil {
    return
  }
  start, _ := tokenRange(ctx.File, right)
  if start < left.End() || strings.ContainsAny(ctx.File.Text()[left.End():start], "\r\n") {
    return
  }
  ctx.Report(node, "Unexpected string concatenation of literals.")
}

// noUselessConcatOperand returns the string or template at the near end of a
// chain of `+`, or nil when something else stands there.
func noUselessConcatOperand(node *shimast.Node, near func(*shimast.BinaryExpression) *shimast.Node) *shimast.Node {
  for node = stripParens(node); node != nil && node.Kind == shimast.KindBinaryExpression; node = stripParens(node) {
    chain := node.AsBinaryExpression()
    if chain.OperatorToken == nil || chain.OperatorToken.Kind != shimast.KindPlusToken {
      return nil
    }
    node = near(chain)
  }
  if isStringLikeLiteral(node) || node != nil && node.Kind == shimast.KindTemplateExpression {
    return node
  }
  return nil
}

// isStringLikeLiteral reports whether `node` is a string literal or a
// no-substitution template literal — the two kinds that can be trivially
// concatenated with `+`.
func isStringLikeLiteral(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return true
  }
  return false
}

// noOctal: `010` octal literal. Has to be opt-in via `0o10` in
// modern code; the legacy form is silently confusing.
// https://eslint.org/docs/latest/rules/no-octal
type noOctal struct{}

func (noOctal) Name() string           { return "no-octal" }
func (noOctal) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindNumericLiteral} }
func (noOctal) Check(ctx *Context, node *shimast.Node) {
  src := nodeText(ctx.File, node)
  src = strings.TrimLeft(src, " \t")
  if len(src) >= 2 && src[0] == '0' && isAsciiDigit(src[1]) {
    ctx.Report(node, "Octal literals should not be used.")
  }
}

// isAsciiDigit reports whether b is an ASCII decimal digit (0–9).
func isAsciiDigit(b byte) bool { return b >= '0' && b <= '9' }

func init() {
  Register(noTemplateCurlyInString{})
  Register(noMultiStr{})
  Register(noUselessConcat{})
  Register(noOctal{})
}
