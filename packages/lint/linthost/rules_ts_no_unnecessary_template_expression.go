// typescript/no-unnecessary-template-expression: a backtick literal
// that carries no template-only behavior is just noise — a regular
// string literal renders the same characters with one fewer indirection.
// typescript-eslint:
// https://typescript-eslint.io/rules/no-unnecessary-template-expression/
//
// Type-aware. Three shapes need no template:
//
//   - A template without an interpolation, on one line and without an escaped
//     backtick. A regular string says the same; upstream leaves it to `quotes`.
//   - A template of nothing but one value that is a string already. The checker
//     answers for a name, as in `${name}`.
//   - An interpolation of a literal, `undefined`, `Infinity`, `NaN` or another
//     template, which can stand in the text itself: `a${"b"}`.
//
// Template types are judged by the same questions. The template of a tag is left
// alone, because the tag reads its raw text.
package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noUnnecessaryTemplateExpression struct{}

func (noUnnecessaryTemplateExpression) Name() string {
  return "typescript/no-unnecessary-template-expression"
}
func (noUnnecessaryTemplateExpression) NeedsTypeChecker() bool {
  return true
}
func (noUnnecessaryTemplateExpression) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindTemplateExpression,
    shimast.KindTemplateLiteralType,
  }
}
func (noUnnecessaryTemplateExpression) Check(ctx *Context, node *shimast.Node) {
  // Tag-function readers (`String.raw`, `dedent`, `gql`, `css`, …) see
  // the raw template payload, so rewriting to a string literal would
  // change observable behavior. A template in a substitution reaches them as
  // a value, and is judged as anywhere else.
  if isTaggedTemplateQuasi(node) {
    return
  }
  switch node.Kind {
  case shimast.KindNoSubstitutionTemplateLiteral:
    if isInterpolated(node) {
      // The template around it has the finding.
      return
    }
    // The parser keeps no raw payload on the node, so the source answers.
    // `\`` means the text escapes a backtick that the template form
    // requires; leave such literals alone so the rewrite is always a pure
    // source change. A line break has no place in a quoted string.
    if strings.ContainsAny(nodeText(ctx.File, node), "\r\n") ||
      strings.Contains(nodeText(ctx.File, node), "\\`") {
      return
    }
    ctx.Report(node, noUnnecessaryTemplateExpressionMessage)
  case shimast.KindTemplateExpression:
    template := node.AsTemplateExpression()
    parts := make([]templateInterpolation, 0, len(template.TemplateSpans.Nodes))
    before := template.Head
    for _, span := range template.TemplateSpans.Nodes {
      after := span.AsTemplateSpan().Literal
      parts = append(parts, templateInterpolation{before: before, value: span.Expression(), after: after})
      before = after
    }
    if value := loneInterpolation(ctx, parts); value != nil {
      if value.Kind == shimast.KindStringLiteral || value.Kind == shimast.KindNoSubstitutionTemplateLiteral ||
        isStringTypedForTemplateCollapse(ctx.Checker.GetTypeAtLocation(value)) {
        ctx.Report(node, noUnnecessaryTemplateExpressionMessage)
        return
      }
    }
    for _, part := range parts {
      reportLiteralInterpolation(ctx, part, templateLiteralValue(ctx, part.value))
    }
  case shimast.KindTemplateLiteralType:
    template := node.AsTemplateLiteralTypeNode()
    parts := make([]templateInterpolation, 0, len(template.TemplateSpans.Nodes))
    before := template.Head
    for _, span := range template.TemplateSpans.Nodes {
      after := span.AsTemplateLiteralTypeSpan().Literal
      parts = append(parts, templateInterpolation{before: before, value: span.AsTemplateLiteralTypeSpan().Type, after: after})
      before = after
    }
    if value := loneInterpolation(ctx, parts); value != nil {
      // A type parameter distributes over the template, and an enum becomes the
      // texts of its members.
      t := ctx.Checker.GetTypeAtLocation(value)
      if t.Flags()&shimchecker.TypeFlagsTypeParameter == 0 && !typeHasEnumMember(t) && isStringTypedForTemplateCollapse(t) {
        ctx.Report(node, noUnnecessaryTemplateExpressionMessage)
        return
      }
    }
    for _, part := range parts {
      reportLiteralInterpolation(ctx, part, templateLiteralType(part.value))
    }
  }
}

// isInterpolated reports whether literal stands alone in the `${}` of a template
// that this rule reads.
func isInterpolated(literal *shimast.Node) bool {
  _, parent := outsideWrappers(literal)
  if parent != nil && parent.Kind == shimast.KindLiteralType {
    parent = parent.Parent
  }
  if parent == nil {
    return false
  }
  switch parent.Kind {
  case shimast.KindTemplateSpan:
    return !isTaggedTemplateQuasi(parent.Parent)
  case shimast.KindTemplateLiteralTypeSpan:
    return true
  }
  return false
}

// templateInterpolation is one `${value}` with the pieces of text around it.
type templateInterpolation struct {
  before, value, after *shimast.Node
}

// loneInterpolation returns the value of a template that holds nothing else, or
// nil. A comment beside the value has no place outside the template.
func loneInterpolation(ctx *Context, parts []templateInterpolation) *shimast.Node {
  if len(parts) != 1 || parts[0].before.Text() != "" || parts[0].after.Text() != "" || parts[0].hasComment(ctx) {
    return nil
  }
  return stripParens(parts[0].value)
}

// hasComment reports whether a comment stands between `${`, the value and `}`.
func (p templateInterpolation) hasComment(ctx *Context) bool {
  text := ctx.File.Text()
  start, end := tokenRange(ctx.File, p.value)
  after, _ := tokenRange(ctx.File, p.after)
  return strings.TrimSpace(text[p.before.End():start]) != "" || strings.TrimSpace(text[end:after]) != ""
}

// reportLiteralInterpolation reports an interpolation of literal, which is nil
// for a value that no text can replace. Blanks at the end of a line are left
// alone: an editor would strip them from the text.
func reportLiteralInterpolation(ctx *Context, part templateInterpolation, literal *shimast.Node) {
  if literal == nil || part.hasComment(ctx) {
    return
  }
  after, _ := tokenRange(ctx.File, part.after)
  switch literal.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    if next := ctx.File.Text()[after+len("}")]; (next == '\n' || next == '\r') && strings.TrimSpace(literal.Text()) == "" {
      return
    }
  }
  ctx.ReportRange(part.before.End()-len("${"), after+len("}"), "Unnecessary interpolation — write the literal into the text of the template.")
}

// templateLiteralValue returns the literal that an interpolated expression is,
// or nil.
func templateLiteralValue(ctx *Context, value *shimast.Node) *shimast.Node {
  value = stripParens(value)
  switch value.Kind {
  case shimast.KindStringLiteral, shimast.KindNumericLiteral, shimast.KindBigIntLiteral, shimast.KindRegularExpressionLiteral,
    shimast.KindTrueKeyword, shimast.KindFalseKeyword, shimast.KindNullKeyword,
    shimast.KindNoSubstitutionTemplateLiteral, shimast.KindTemplateExpression:
    return value
  case shimast.KindIdentifier:
    switch identifierText(value) {
    case "undefined", "Infinity", "NaN":
      if namesGlobal(ctx, value) {
        return value
      }
    }
  }
  return nil
}

// templateLiteralType returns the literal that an interpolated type spells, or
// nil. A negative number is an expression and no literal.
func templateLiteralType(value *shimast.Node) *shimast.Node {
  switch value.Kind {
  case shimast.KindUndefinedKeyword:
    return value
  case shimast.KindLiteralType:
    if literal := value.AsLiteralTypeNode().Literal; literal.Kind != shimast.KindPrefixUnaryExpression {
      return literal
    }
  }
  return nil
}

// typeHasEnumMember reports whether an enum gives one of the values of t.
func typeHasEnumMember(t *shimchecker.Type) bool {
  if t.Flags()&shimchecker.TypeFlagsUnionOrIntersection != 0 && slices.ContainsFunc(t.Types(), typeHasEnumMember) {
    return true
  }
  return t.Flags()&shimchecker.TypeFlagsEnumLike != 0
}

const noUnnecessaryTemplateExpressionMessage = "Unnecessary template literal — replace the backtick form with a regular string literal."

// isStringTypedForTemplateCollapse reports whether `t` is provably a
// string-like type whose interpolation in “ `${x}` “ is a no-op
// coercion. `any`, `unknown` and `never` prove no string. A union collapses only
// when every constituent is itself string-like. One such part is enough for an
// intersection, as in the branded `string & { brand: 1 }`.
func isStringTypedForTemplateCollapse(t *shimchecker.Type) bool {
  if t == nil {
    return false
  }
  flags := t.Flags()
  if flags&(shimchecker.TypeFlagsAny|shimchecker.TypeFlagsUnknown|shimchecker.TypeFlagsNever) != 0 {
    return false
  }
  if flags&shimchecker.TypeFlagsIntersection != 0 {
    return slices.ContainsFunc(t.Types(), isStringTypedForTemplateCollapse)
  }
  if flags&shimchecker.TypeFlagsUnion != 0 {
    for _, part := range t.Types() {
      if !isStringTypedForTemplateCollapse(part) {
        return false
      }
    }
    return true
  }
  return flags&shimchecker.TypeFlagsStringLike != 0
}

func init() {
  Register(noUnnecessaryTemplateExpression{})
}
