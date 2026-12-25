package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// noEval: forbid `eval(...)` calls and every other read of the global function:
// `const run = eval`, `(0, eval)(...)` and `globalThis.eval`. A call by the bare
// name counts whatever declares it. Any other use counts for the global alone.
// https://eslint.org/docs/latest/rules/no-eval
type noEval struct{}

func (noEval) Name() string { return "no-eval" }
func (noEval) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindIdentifier,
    shimast.KindPropertyAccessExpression,
    shimast.KindElementAccessExpression,
  }
}
func (noEval) Check(ctx *Context, node *shimast.Node) {
  call := callOfFunction(node)
  if node.Kind == shimast.KindIdentifier {
    if identifierText(node) != "eval" || !isValueReference(node) || call == nil && !namesGlobal(ctx, node) {
      return
    }
  } else {
    member, ok := referenceMemberParts(node)
    if !ok || member.private || member.staticKey == nil || *member.staticKey != "eval" ||
      !isGlobalObject(ctx, member.object, "window", "globalThis", "global") {
      return
    }
  }
  if call != nil {
    node = call
  }
  ctx.Report(node, "eval can be harmful.")
}

// callOfFunction returns the call that has function as its callee, or nil.
func callOfFunction(function *shimast.Node) *shimast.Node {
  parent := function.Parent
  for parent != nil && parent.Kind == shimast.KindParenthesizedExpression {
    function, parent = parent, parent.Parent
  }
  if parent != nil && parent.Kind == shimast.KindCallExpression && parent.AsCallExpression().Expression == function {
    return parent
  }
  return nil
}

// noScriptUrl: forbid `"javascript:..."` literals. Often used to inject
// inline JS via DOM `href`/`src`; legacy and dangerous. The text of a tagged
// template is what its tag makes of it.
// https://eslint.org/docs/latest/rules/no-script-url
type noScriptURL struct{}

func (noScriptURL) Name() string { return "no-script-url" }
func (noScriptURL) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral}
}
func (noScriptURL) Check(ctx *Context, node *shimast.Node) {
  text := stringLiteralText(node)
  if isJavaScriptURL(text) && !isTaggedTemplateQuasi(node) {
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
