// unicorn/prefer-string-replace-all: `text.replace(/a/g, "x")` is the
// pre-ES2021 idiom for "replace every occurrence". `String#replaceAll` does the
// same without the flag detour.
//
// AST-only: a `.replace(…)` call whose first argument is a regular expression
// literal with the `g` flag. The pattern must stand for one fixed text, so that
// a string can take its place: plain characters and escaped punctuation, as in
// `/\./g`. The flags `i` (case folding) and `y` (sticky matching) are something
// a string cannot say.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-string-replace-all.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferStringReplaceAll struct{}

func (unicornPreferStringReplaceAll) Name() string { return "unicorn/prefer-string-replace-all" }
func (unicornPreferStringReplaceAll) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferStringReplaceAll) Check(ctx *Context, node *shimast.Node) {
  callee := node.Expression()
  if callee.Kind != shimast.KindPropertyAccessExpression || identifierText(callee.Name()) != "replace" ||
    len(node.Arguments()) == 0 {
    return
  }
  first := stripParens(node.Arguments()[0])
  if first.Kind != shimast.KindRegularExpressionLiteral {
    return
  }
  parsed, err := regexParseLiteral(nodeText(ctx.File, first))
  if err != nil || !strings.Contains(parsed.Flags, "g") || strings.ContainsAny(parsed.Flags, "iy") ||
    !regexpIsFixedText(regexpTermsOf(parsed)) {
    return
  }
  ctx.Report(node, "Prefer `String#replaceAll(literal, replacement)` over `replace(/literal/g, replacement)`.")
}

// regexpTermsOf returns the terms the pattern matches one after the other. An
// alternation is one term.
func regexpTermsOf(pattern *regexRegExpNode) []regexNode {
  switch body := pattern.Body.(type) {
  case nil:
    return nil
  case *regexAlternativeNode:
    return body.Expressions
  default:
    return []regexNode{body}
  }
}

// regexpIsFixedText reports whether the terms are characters that stand for
// themselves, one at least.
func regexpIsFixedText(terms []regexNode) bool {
  for _, term := range terms {
    if character, ok := term.(*regexCharNode); !ok || character.Kind != "simple" {
      return false
    }
  }
  return len(terms) != 0
}

func init() {
  Register(unicornPreferStringReplaceAll{})
}
