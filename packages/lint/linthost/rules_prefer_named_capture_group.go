// preferNamedCaptureGroup: an unnamed capturing group `(…)` in a
// regular expression has to be referenced by ordinal number.
// Named groups `(?<name>…)` document the captured value at the
// definition site and survive pattern edits that would otherwise renumber
// the groups silently.
// https://eslint.org/docs/latest/rules/prefer-named-capture-group
//
// AST-only: scan the pattern of every `RegularExpressionLiteral` and of every
// text given to the global `RegExp`, stepping past escapes and character
// classes (where `(` is a literal '(' rather than a group opener). Each `(`
// that no `?` follows is an unnamed capture group and is reported with its
// text, since one pattern can hold several.
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type preferNamedCaptureGroup struct{}

func (preferNamedCaptureGroup) Name() string { return "prefer-named-capture-group" }
func (preferNamedCaptureGroup) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindRegularExpressionLiteral,
    shimast.KindCallExpression,
    shimast.KindNewExpression,
  }
}
func (preferNamedCaptureGroup) Check(ctx *Context, node *shimast.Node) {
  var pattern string
  if node.Kind == shimast.KindRegularExpressionLiteral {
    raw := nodeText(ctx.File, node)
    closing := lastSlashOutsideClass(raw)
    if closing <= 0 {
      return
    }
    pattern = raw[1:closing]
  } else {
    arguments := globalRegExpArguments(ctx, node)
    if len(arguments) == 0 {
      return
    }
    // A regular expression literal in this place answers for itself.
    pattern = stringLiteralText(stripParens(arguments[0]))
  }
  for _, group := range regexpUnnamedCaptures(pattern) {
    ctx.Report(node, "Capture group '"+group+"' should be converted to a named or non-capturing group.")
  }
}

// regexpUnnamedCaptures returns the text of each capturing group of `pattern`
// without a name, in the order they open, or nothing when the parentheses do
// not match. Every other group starts with `(?`: non-capturing (`(?:…)`), flag
// modifiers (`(?i:…)`), named (`(?<name>…)`) and lookaround (`(?=…)`, `(?!…)`,
// `(?<=…)`, `(?<!…)`). The scan skips escape sequences and character-class
// contents because `(` is a literal byte in those positions and never opens a
// group. A nested `v` class needs no depth, since `(` must be escaped inside
// one.
func regexpUnnamedCaptures(pattern string) []string {
  type opening struct {
    start int
    // group is the index in groups, or -1 for a group that is not reported.
    group int
  }
  var groups []string
  var open []opening
  inClass := false
  for i := 0; i < len(pattern); i++ {
    ch := pattern[i]
    if ch == '\\' {
      i++
      continue
    }
    if inClass {
      if ch == ']' {
        inClass = false
      }
      continue
    }
    switch ch {
    case '[':
      inClass = true
    case '(':
      group := -1
      if i+1 >= len(pattern) || pattern[i+1] != '?' {
        group = len(groups)
        groups = append(groups, "")
      }
      open = append(open, opening{start: i, group: group})
    case ')':
      if len(open) == 0 {
        return nil
      }
      last := open[len(open)-1]
      open = open[:len(open)-1]
      if last.group >= 0 {
        groups[last.group] = pattern[last.start : i+1]
      }
    }
  }
  if len(open) != 0 {
    return nil
  }
  return groups
}

// lastSlashOutsideClass returns the index of the closing `/` of a regex
// literal, accounting for `/` characters that appear inside escapes or
// character classes. Returns -1 when no closing slash is found.
func lastSlashOutsideClass(raw string) int {
  if len(raw) < 2 || raw[0] != '/' {
    return -1
  }
  inClass := false
  for i := 1; i < len(raw); i++ {
    ch := raw[i]
    if ch == '\\' {
      i++
      continue
    }
    if inClass {
      if ch == ']' {
        inClass = false
      }
      continue
    }
    if ch == '[' {
      inClass = true
      continue
    }
    if ch == '/' {
      return i
    }
  }
  return -1
}

func init() {
  Register(preferNamedCaptureGroup{})
}
