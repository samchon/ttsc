package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// formatArrowParens normalizes the parentheses around a single-parameter
// arrow function, mirroring Prettier's `arrowParens`:
//
//   - prefer "always" (Prettier default): a bare `x => x` gains parens,
//     becoming `(x) => x`.
//   - prefer "avoid": `(x) => x` drops them, becoming `x => x`.
//
// Only a single parameter that is a plain identifier with no type
// annotation, default, rest, optional `?`, or modifier is affected, every
// other shape (`(x: T)`, `({ x })`, `(...x)`, `(x = 1)`, `(x?)`, `(x, y)`,
// `()`) keeps its parentheses in both modes, exactly as Prettier does.
// `async x => x` is handled too: the modifier sits before the parameter, so
// the parameter-name span is unaffected. A legal trailing comma (`(x,) => x`)
// counts as already parenthesized — a trailing comma can only exist inside a
// parameter-list paren pair — so "always" leaves it alone and "avoid" deletes
// the comma together with the parens (`x => x`, matching Prettier).
//
// The rule rewrites only the parameter span (`x` <-> `(x)`), never the body
// or the `=>`, so a chained arrow `a => b => …` has each eligible arm
// normalized independently. Idempotent: a parameter already in the
// preferred shape compares equal and emits nothing.
type formatArrowParens struct{ optionsRule }

// formatArrowParensOptions holds the preference and the effective `semi`
// setting, which decides how a statement may begin with a parenthesis.
type formatArrowParensOptions struct {
  Prefer string `json:"prefer"`
  Semi   *bool  `json:"semi"`
}

var formatArrowParensOptionsCache = newJSONOptionsCache[formatArrowParensOptions](nil)

func (formatArrowParens) Name() string   { return "format/arrow-parens" }
func (formatArrowParens) IsFormat() bool { return true }

func (formatArrowParens) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindArrowFunction}
}

func (formatArrowParens) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil || node == nil {
    return
  }
  arrow := node.AsArrowFunction()
  if arrow == nil || arrow.Parameters == nil {
    return
  }
  params := authoredNodes(arrow.Parameters.Nodes)
  if len(params) != 1 || params[0] == nil {
    return
  }
  param := params[0]
  if !isBareIdentifierParam(param) {
    return
  }
  // A type-parameter list (`<T>(x) => …`) forces the parameter parens in
  // both modes (a bare `<T>x =>` is not valid), so leave such an arrow
  // alone, its parens are mandatory, not stylistic.
  if arrow.TypeParameters != nil && len(authoredNodes(arrow.TypeParameters.Nodes)) > 0 {
    return
  }
  // A return-type annotation (`(x): T => …`) also requires the parens. A type
  // that `@returns` declares is not one.
  if arrow.Type != nil && !isJSDocGraft(arrow.Type) {
    return
  }

  opts, _ := formatArrowParensOptionsCache.getForContext(ctx)
  prefer := opts.Prefer
  if prefer != "avoid" {
    prefer = "always"
  }

  src := ctx.File.Text()
  nameStart := shimscanner.SkipTrivia(src, param.Pos())
  nameEnd := param.End()
  if nameStart < 0 || nameEnd <= nameStart || nameEnd > len(src) {
    return
  }

  // Removing the enclosing span could delete a comment in it. Prettier's
  // parameter and dangling-comment checks likewise prevent parenthesis
  // omission, not all formatting changes to the arrow.
  if arrowParamRegionHasComment(src, param.Pos(), nameStart, nameEnd) {
    return
  }

  // The `)` tells whether the parameter is wrapped, since the `(` before the
  // one of `f(x => x)` belongs to the call. The search starts at the end of the
  // list and not of the name, because the list covers a trailing comma. A node
  // starts where the token before it ends, so the `(` stands right before the
  // parameter.
  closeParen := findTokenAfter(src, arrow.Parameters.End(), ')')
  wrapped := closeParen >= 0
  openParen := param.Pos() - 1

  switch prefer {
  case "avoid":
    if !wrapped {
      return // already bare
    }
    // Replace `( … name … )` with just the name, apart from a keyword that
    // touches the parenthesis (`async(x) => x`).
    name := src[nameStart:nameEnd]
    if openParen > 0 && isBraceContinuationIdentifierByte(src[openParen-1]) {
      name = " " + name
    }
    ctx.ReportRangeFix(
      openParen,
      closeParen+1,
      "Single-parameter arrow should omit parentheses.",
      TextEdit{Pos: openParen, End: closeParen + 1, Text: name},
    )
  default: // always
    if wrapped {
      return // already parenthesized
    }
    open := leadingParenthesis(src, node, nameStart, opts.Semi == nil || *opts.Semi)
    if open == "" {
      return
    }
    ctx.ReportRangeFix(
      nameStart,
      nameEnd,
      "Single-parameter arrow should keep parentheses.",
      TextEdit{Pos: nameStart, End: nameEnd, Text: open + src[nameStart:nameEnd] + ")"},
    )
  }
}

// isBareIdentifierParam reports whether `param` is a plain identifier
// parameter: no rest `...`, no optional `?`, no type annotation, no default,
// no modifier (a parameter property), and an identifier name. Only such a
// parameter is eligible for arrow-paren normalization; every richer shape
// keeps its parentheses in both Prettier modes. The type and the optionality
// `@param` declares are not part of the parameter's own text.
func isBareIdentifierParam(param *shimast.Node) bool {
  decl := param.AsParameterDeclaration()
  if decl == nil {
    return false
  }
  if decl.DotDotDotToken != nil || decl.Initializer != nil ||
    decl.QuestionToken != nil && !isJSDocGraft(decl.QuestionToken) ||
    decl.Type != nil && !isJSDocGraft(decl.Type) {
    return false
  }
  if mods := param.Modifiers(); mods != nil && len(mods.Nodes) > 0 {
    return false
  }
  name := param.Name()
  return name != nil && name.Kind == shimast.KindIdentifier
}

// arrowParamRegionHasComment reports whether a comment stands before the name
// of the single parameter or between it and `=>`, beside the comma and the
// parenthesis there. Prettier keeps the parentheses for a comment behind them
// too (`(x) /* c */ => x`).
func arrowParamRegionHasComment(src string, paramPos, nameStart, nameEnd int) bool {
  if gapHasComment(src, paramPos, nameStart) {
    return true
  }
  for pos := nameEnd; ; pos++ {
    next := shimscanner.SkipTrivia(src, pos)
    if gapHasComment(src, pos, next) {
      return true
    }
    if next >= len(src) || src[next] != ',' && src[next] != ')' {
      return false
    }
    pos = next
  }
}

func init() {
  Register(formatArrowParens{})
}
