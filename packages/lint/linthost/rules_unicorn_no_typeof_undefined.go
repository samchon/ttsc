// unicorn/no-typeof-undefined: comparing `typeof X` against the string literal
// `"undefined"` is a leftover guard from pre-strict-mode code, when referencing
// an undeclared identifier threw a ReferenceError. Modern code can compare the
// value to `undefined` directly, which is shorter and reads as the intent it
// actually expresses.
//
// The match mirrors upstream exactly:
//
//   - the `typeof` must be the LEFT operand of `===` / `==` / `!==` / `!=`
//     (a reversed `"undefined" === typeof x` is left alone),
//   - the right operand must be a string Literal whose value is `undefined`
//     (a template literal “ `undefined` “ is a TemplateLiteral, never a
//     Literal, so it is excluded), and
//   - a global operand is skipped unless `checkGlobalVariables` is enabled,
//     because rewriting `typeof window === "undefined"` to `window ===
//     undefined` throws a ReferenceError when the global is undeclared. A name
//     that an ambient declaration only says to exist can be absent as well.
//     Every other operand (member access, call, `this`, literal) is never a
//     global identifier and stays checked.
//
// The autofix removes the `typeof` keyword, upgrades `==` / `!=` to their
// strict form, and replaces the `"undefined"` literal with the `undefined`
// identifier. Where the operand alone would continue the line before, open a
// block or a declaration, or leave a `return` without its value, the diagnostic
// reports without a fix (`replaceExpression`); upstream inserts a guarding `;`
// or parentheses in some of these places. When `checkGlobalVariables`
// surfaces a global, the same edits are offered as an opt-in suggestion instead
// of an automatic fix, matching upstream.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-typeof-undefined.md
package linthost

import (
  "bytes"
  "encoding/json"
  "errors"
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

type unicornNoTypeofUndefined struct{ optionsRule }

// unicornNoTypeofUndefinedOptions is the decoded option payload. Upstream's
// only option is `checkGlobalVariables`, defaulting to false.
type unicornNoTypeofUndefinedOptions struct {
  checkGlobalVariables bool
}

func (unicornNoTypeofUndefined) Name() string { return "unicorn/no-typeof-undefined" }
func (unicornNoTypeofUndefined) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression}
}

var unicornNoTypeofUndefinedOptionsCache = newRuleOptionsCache(decodeUnicornNoTypeofUndefinedOptions)

func (unicornNoTypeofUndefined) ValidateOptions(raw json.RawMessage) error {
  _, err := unicornNoTypeofUndefinedOptionsCache.get(raw)
  return err
}

func (unicornNoTypeofUndefined) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil || node == nil {
    return
  }
  options, err := unicornNoTypeofUndefinedOptionsCache.getForContext(ctx)
  if err != nil {
    return
  }
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil || expr.Left == nil || expr.Right == nil {
    return
  }
  switch expr.OperatorToken.Kind {
  case shimast.KindEqualsEqualsEqualsToken,
    shimast.KindEqualsEqualsToken,
    shimast.KindExclamationEqualsEqualsToken,
    shimast.KindExclamationEqualsToken:
  default:
    return
  }
  // Upstream requires `binaryExpression.left` to be the `typeof` unary; the
  // reversed operand order is one of its explicit valid cases. ESTree has no
  // node for the parentheses around either operand, and the fix keeps them.
  left, right := stripParens(expr.Left), stripParens(expr.Right)
  if left.Kind != shimast.KindTypeOfExpression {
    return
  }
  // `isLiteral(right, 'undefined')` matches an ESTree Literal only. A
  // NoSubstitutionTemplateLiteral is a TemplateLiteral, so it never matches.
  if right.Kind != shimast.KindStringLiteral {
    return
  }
  if lit := right.AsStringLiteral(); lit == nil || lit.Text != "undefined" {
    return
  }

  typeofExpr := left.AsTypeOfExpression()
  if typeofExpr == nil || typeofExpr.Expression == nil {
    return
  }
  // `typeof (foo)` reads through to `foo` for the global-identifier test, too.
  // Any other operand, such as a member or a call, stays checked.
  operand := stripParens(typeofExpr.Expression)
  isGlobal := operand.Kind == shimast.KindIdentifier && namesGlobal(ctx, operand)
  if isGlobal && !options.checkGlobalVariables {
    return
  }

  text := ctx.File.Text()
  typeofStart := shimscanner.SkipTrivia(text, left.Pos())
  const typeofKeyword = "typeof"
  typeofEnd := typeofStart + len(typeofKeyword)
  if typeofStart < 0 || typeofEnd > len(text) || text[typeofStart:typeofEnd] != typeofKeyword {
    return
  }

  const message = "Compare with `undefined` directly instead of using `typeof`."
  edits, safe := unicornNoTypeofUndefinedFix(text, expr, typeofStart, typeofEnd)
  if !safe {
    ctx.ReportRange(typeofStart, typeofEnd, message)
    return
  }
  if isGlobal {
    // Reachable only under checkGlobalVariables. Rewriting a global can throw,
    // so upstream advertises an opt-in suggestion rather than an autofix.
    ctx.ReportRangeSuggestion(
      typeofStart,
      typeofEnd,
      message,
      unicornNoTypeofUndefinedSuggestionTitle(expr.OperatorToken.Kind),
      edits...,
    )
    return
  }
  ctx.ReportRangeFix(typeofStart, typeofEnd, message, edits...)
}

// decodeUnicornNoTypeofUndefinedOptions parses the `checkGlobalVariables`
// option. An absent payload keeps the upstream default (false); an unknown key,
// a non-object payload, or a non-boolean value is rejected so a malformed
// config fails loudly instead of silently defaulting.
func decodeUnicornNoTypeofUndefinedOptions(raw json.RawMessage) (unicornNoTypeofUndefinedOptions, error) {
  options := unicornNoTypeofUndefinedOptions{}
  trimmed := bytes.TrimSpace(raw)
  if len(trimmed) == 0 {
    return options, nil
  }
  if trimmed[0] != '{' {
    return options, errors.New("options must be an object")
  }
  var rawFields map[string]json.RawMessage
  if err := json.Unmarshal(trimmed, &rawFields); err != nil {
    return options, fmt.Errorf("options must be an object: %w", err)
  }
  for name := range rawFields {
    if name != "checkGlobalVariables" {
      return options, fmt.Errorf("unknown option %q", name)
    }
  }
  if value, ok := rawFields["checkGlobalVariables"]; ok {
    if bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
      return options, errors.New(`option "checkGlobalVariables" must be a boolean`)
    }
    if err := json.Unmarshal(value, &options.checkGlobalVariables); err != nil {
      return options, fmt.Errorf(`option "checkGlobalVariables" must be a boolean: %w`, err)
    }
  }
  return options, nil
}

// unicornNoTypeofUndefinedFix builds the upstream autofix edits and reports
// whether they are safe to apply. The three edits — remove `typeof` plus the
// whitespace after it, upgrade `==`/`!=`, and replace the literal — reproduce
// upstream's non-hazard rewrite. `replaceExpression` decides whether the
// operand can stand where `typeof` stood.
func unicornNoTypeofUndefinedFix(
  text string,
  expr *shimast.BinaryExpression,
  typeofStart, typeofEnd int,
) ([]TextEdit, bool) {
  // Drop `typeof` and the whitespace run that follows it, mirroring
  // `fixer.remove(typeofToken)` + `removeSpacesAfter(typeofToken)`. The run
  // stops at the operand or an intervening comment, so a same-line comment is
  // preserved rather than deleted.
  removeEnd := typeofEnd
  for removeEnd < len(text) && (text[removeEnd] == ' ' || text[removeEnd] == '\t') {
    removeEnd++
  }
  removal, ok := replaceExpression(text, stripParens(expr.Left), typeofStart, removeEnd, "")
  if !ok {
    return nil, false
  }
  edits := make([]TextEdit, 0, 3)
  edits = append(edits, removal)

  if expr.OperatorToken.Kind == shimast.KindEqualsEqualsToken ||
    expr.OperatorToken.Kind == shimast.KindExclamationEqualsToken {
    edits = append(edits, TextEdit{
      Pos:  expr.OperatorToken.End(),
      End:  expr.OperatorToken.End(),
      Text: "=",
    })
  }

  literal := stripParens(expr.Right)
  literalStart := shimscanner.SkipTrivia(text, literal.Pos())
  edits = append(edits, TextEdit{Pos: literalStart, End: literal.End(), Text: "undefined"})
  return edits, true
}

// unicornNoTypeofUndefinedSuggestionTitle renders upstream's suggestion label,
// whose operator is `!==` for a negated comparison and `===` otherwise.
func unicornNoTypeofUndefinedSuggestionTitle(operator shimast.Kind) string {
  replacement := "==="
  if operator == shimast.KindExclamationEqualsEqualsToken ||
    operator == shimast.KindExclamationEqualsToken {
    replacement = "!=="
  }
  return "Switch to `… " + replacement + " undefined`."
}

func init() {
  Register(unicornNoTypeofUndefined{})
}
