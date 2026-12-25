// unicorn/no-console-spaces: `console.log("a ", "b")` produces
// `"a  b"` with a doubled space because the runtime already inserts a
// single ASCII space between arguments. Leading/trailing whitespace on
// the literal duplicates that separator and is almost always a leftover
// from hand-formatting. The rule flags a string or template argument whose
// single leading or trailing space meets that separator. The space before
// the first argument and after the last one meets none.
//
// AST-only: dispatch on `CallExpression`, match a `console.<method>` callee
// against the six common log methods, and report each argument. A local
// `console` is not the runtime's.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-console-spaces.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoConsoleSpaces struct{}

func (unicornNoConsoleSpaces) Name() string { return "unicorn/no-console-spaces" }
func (unicornNoConsoleSpaces) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornNoConsoleSpaces) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil ||
    call.Expression.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  access := call.Expression.AsPropertyAccessExpression()
  if access == nil || identifierText(access.Expression) != "console" || !namesGlobal(ctx, access.Expression) {
    return
  }
  switch identifierText(access.Name()) {
  case "log", "warn", "error", "info", "debug", "trace":
  default:
    return
  }
  if call.Arguments == nil {
    return
  }
  arguments := call.Arguments.Nodes
  for index, arg := range arguments {
    text := unicornConsoleText(ctx.File, stripParens(arg))
    if index != 0 && beginsWithOneSpace(text) ||
      index != len(arguments)-1 && endsWithOneSpace(text) {
      ctx.Report(arg, "Don't include leading or trailing spaces in `console.<method>` arguments.")
    }
  }
}

// unicornConsoleText returns what a string or a template spells between its
// quotes, or "" for another argument. A space written as an escape is meant.
func unicornConsoleText(file *shimast.SourceFile, node *shimast.Node) string {
  switch node.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral, shimast.KindTemplateExpression:
    if text := nodeText(file, node); len(text) > 1 {
      return text[1 : len(text)-1]
    }
  }
  return ""
}

// beginsWithOneSpace reports whether text begins with a single space and says
// something else. Wider indentation and a lone separator are meant.
func beginsWithOneSpace(text string) bool {
  return len(text) > 1 && text[0] == ' ' && text[1] != ' '
}

func endsWithOneSpace(text string) bool {
  return len(text) > 1 && text[len(text)-1] == ' ' && text[len(text)-2] != ' '
}

func init() {
  Register(unicornNoConsoleSpaces{})
}
