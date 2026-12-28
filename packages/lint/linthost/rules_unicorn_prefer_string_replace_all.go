// unicorn/prefer-string-replace-all: `text.replace(/a/g, "x")` is the
// pre-ES2021 idiom for "replace every occurrence". `text.replaceAll(…)` says it
// in its name, and takes a string where the pattern is one fixed text.
//
// The rule reads a call of `replace` with two arguments whose first one is a
// regular expression with the flag `g`: a literal, a `RegExp` with its flags
// written out, or a constant that holds one of them. It is reported on the name
// of the method. In a call that already says `replaceAll`, a literal that stands
// for one text is reported with that text, as `'.'` for `/\./g`. Any flag beside
// `g`, `u` and `v` says something that a string cannot, so such a literal passes.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-string-replace-all.md
package linthost

import (
  "strconv"
  "strings"
  "unicode/utf16"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferStringReplaceAll struct{}

func (unicornPreferStringReplaceAll) Name() string { return "unicorn/prefer-string-replace-all" }
func (unicornPreferStringReplaceAll) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferStringReplaceAll) Check(ctx *Context, node *shimast.Node) {
  callee := stripParens(node.Expression())
  if callee.Kind != shimast.KindPropertyAccessExpression || node.AsCallExpression().QuestionDotToken != nil {
    return
  }
  method, arguments := identifierText(callee.Name()), node.Arguments()
  if method != "replace" && method != "replaceAll" || len(arguments) != 2 ||
    arguments[1].Kind == shimast.KindSpreadElement || !matchesEveryOccurrence(ctx, arguments[0]) {
    return
  }
  if method == "replace" {
    ctx.Report(callee.Name(), "Prefer `String#replaceAll()` over `String#replace()`.")
    return
  }
  pattern := stripParens(arguments[0])
  text, isText := regexpAsStringLiteral(ctx, pattern)
  if !isText {
    return
  }
  if len(utf16.Encode([]rune(text))) >= 20 {
    text = "a string literal"
  }
  ctx.Report(pattern, "This pattern can be replaced with "+text+".")
}

// matchesEveryOccurrence reports whether node is known to be a regular
// expression with the flag `g`. Constants are followed once each, because two
// of them may name each other.
func matchesEveryOccurrence(ctx *Context, node *shimast.Node) bool {
  followed := map[*shimast.Node]bool{}
  for node = stripParens(node); node != nil && !followed[node]; node = stripParens(node) {
    followed[node] = true
    switch node.Kind {
    case shimast.KindRegularExpressionLiteral:
      return regexpLiteralIsGlobal(ctx.File, node)
    case shimast.KindIdentifier:
      node = constantInitializer(ctx, node)
    case shimast.KindNewExpression, shimast.KindCallExpression:
      arguments := node.Arguments()
      if len(arguments) == 0 || arguments[0].Kind == shimast.KindSpreadElement || !readsBareGlobal(ctx, node.Expression(), "RegExp") {
        return false
      }
      if len(arguments) > 1 {
        return strings.Contains(stringLiteralText(arguments[1]), "g")
      }
      node = arguments[0]
    default:
      return false
    }
  }
  return false
}

// regexpAsStringLiteral returns the string literal that finds what the regular
// expression literal does with the flag `g`, and false when there is none.
func regexpAsStringLiteral(ctx *Context, pattern *shimast.Node) (string, bool) {
  if pattern.Kind != shimast.KindRegularExpressionLiteral {
    return "", false
  }
  parsed, err := regexParseLiteral(nodeText(ctx.File, pattern))
  if err != nil || strings.Trim(parsed.Flags, "guv") != "" {
    return "", false
  }
  terms := regexpTermsOf(parsed)
  text := strings.Builder{}
  for _, term := range terms {
    character, ok := term.(*regexCharNode)
    if !ok {
      return "", false
    }
    written, ok := regexpCharAsString(character)
    if !ok {
      return "", false
    }
    text.WriteString(written)
  }
  return "'" + text.String() + "'", len(terms) != 0
}

// regexpCharAsString returns the character between single quotes, in its own
// escape where a string has the same one.
func regexpCharAsString(character *regexCharNode) (string, bool) {
  codePoint := character.CodePoint
  switch character.Kind {
  case "simple":
    if character.Symbol == "'" || character.Symbol == "\\" {
      return "\\" + character.Symbol, true
    }
    return character.Symbol, true
  case "control":
    // The dangling `\c` stands for two characters.
    if len(character.Value) != 3 {
      return "", false
    }
    codePoint = int(character.Value[2]) % 32
  case "oct", "decimal":
    // `\8` and `\9` stand for their digit.
    if character.CodePointState != regexFieldValue {
      return character.Value[1:], true
    }
  default:
    return character.Value, character.CodePointState == regexFieldValue
  }
  switch codePoint {
  case '\r':
    return "\\r", true
  case '\n':
    return "\\n", true
  case '\t':
    return "\\t", true
  }
  return "\\u{" + strconv.FormatInt(int64(codePoint), 16) + "}", true
}

func init() {
  Register(unicornPreferStringReplaceAll{})
}
