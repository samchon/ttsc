package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// noEval: forbid `eval(...)` calls and the indirect calls that run the same
// function in the global scope: `(0, eval)(...)` and `globalThis.eval(...)`.
// https://eslint.org/docs/latest/rules/no-eval
type noEval struct{}

func (noEval) Name() string           { return "no-eval" }
func (noEval) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindCallExpression} }
func (noEval) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil {
    return
  }
  callee := stripParens(call.Expression)
  for callee != nil && callee.Kind == shimast.KindBinaryExpression &&
    callee.AsBinaryExpression().OperatorToken.Kind == shimast.KindCommaToken {
    callee = stripParens(callee.AsBinaryExpression().Right)
  }
  if globalFunctionName(callee, "window", "globalThis", "global") == "eval" {
    ctx.Report(node, "eval can be harmful.")
  }
}

// globalFunctionName returns the name of a global function that callee reads,
// bare or as a member of one of the named global objects. It returns "" for
// every other expression.
func globalFunctionName(callee *shimast.Node, objects ...string) string {
  callee = stripParens(callee)
  if callee == nil {
    return ""
  }
  if member, ok := referenceMemberParts(callee); ok && member.staticKey != nil && !member.private {
    object := identifierText(stripParens(member.object))
    for _, name := range objects {
      if object == name {
        return *member.staticKey
      }
    }
    return ""
  }
  return identifierText(callee)
}

// noScriptUrl: forbid `"javascript:..."` literals. Often used to inject
// inline JS via DOM `href`/`src`; legacy and dangerous.
// https://eslint.org/docs/latest/rules/no-script-url
type noScriptURL struct{}

func (noScriptURL) Name() string { return "no-script-url" }
func (noScriptURL) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral}
}
func (noScriptURL) Check(ctx *Context, node *shimast.Node) {
  text := stringLiteralText(node)
  if isJavaScriptURL(text) {
    ctx.Report(node, "Script URL is a form of eval.")
  }
}

// isJavaScriptURL reports whether text starts with the "javascript:" scheme
// (case-insensitively, ASCII only). The manual loop avoids importing strings
// just for strings.ToLower and keeps the hot path allocation-free.
func isJavaScriptURL(text string) bool {
  const prefix = "javascript:"
  if len(text) < len(prefix) {
    return false
  }
  for i := 0; i < len(prefix); i++ {
    c := text[i]
    if c >= 'A' && c <= 'Z' {
      c += 'a' - 'A'
    }
    if c != prefix[i] {
      return false
    }
  }
  return true
}

func init() {
  Register(noEval{})
  Register(noScriptURL{})
}
