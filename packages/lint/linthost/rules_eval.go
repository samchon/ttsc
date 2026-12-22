package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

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

// isGlobalObject reports whether node reads the global object: by one of names,
// through a member such as `window.window`, or as `this` at the top of a script.
func isGlobalObject(ctx *Context, node *shimast.Node, names ...string) bool {
  node = stripParens(node)
  if node == nil {
    return false
  }
  if node.Kind == shimast.KindThisKeyword {
    return ctx.File.ExternalModuleIndicator == nil && !hasThisBindingAncestor(node)
  }
  if member, ok := referenceMemberParts(node); ok {
    return member.staticKey != nil && !member.private && slices.Contains(names, *member.staticKey) &&
      isGlobalObject(ctx, member.object, *member.staticKey)
  }
  return slices.Contains(names, identifierText(node)) && namesGlobal(ctx, node)
}

// namesGlobal reports whether the identifier reads a global: the file declares
// nothing for it, or only says by an ambient declaration that it exists.
func namesGlobal(ctx *Context, identifier *shimast.Node) bool {
  return meansGlobalAt(ctx, identifier, identifierText(identifier))
}

// meansGlobalAt reports whether name would read a global where node stands.
func meansGlobalAt(ctx *Context, node *shimast.Node, name string) bool {
  binding := lexicalScopesOf(ctx, node).bindingNamed(node, name)
  return binding == nil || isAmbientDeclaration(binding.declaration)
}

// globalNameIn returns the name in names by which node reads a global, or "".
func globalNameIn(ctx *Context, node *shimast.Node, names map[string]struct{}) string {
  node = stripParens(node)
  name := identifierText(node)
  if _, ok := names[name]; !ok || !namesGlobal(ctx, node) {
    return ""
  }
  return name
}

// readsGlobal returns the name in names of the global that node reads, bare or
// as a member of the global object, or "". The scopes of the file are asked only
// for a matching name.
func readsGlobal(ctx *Context, node *shimast.Node, names ...string) string {
  node = stripParens(node)
  if node == nil {
    return ""
  }
  if member, ok := referenceMemberParts(node); ok {
    if member.staticKey != nil && !member.private && slices.Contains(names, *member.staticKey) &&
      isGlobalObject(ctx, member.object, "window", "globalThis", "global", "self") {
      return *member.staticKey
    }
    return ""
  }
  if name := identifierText(node); slices.Contains(names, name) && namesGlobal(ctx, node) {
    return name
  }
  return ""
}

// readsGlobalMember reports whether node reads member of the global named
// object, as `Math.pow` and `Math["pow"]` do.
func readsGlobalMember(ctx *Context, node *shimast.Node, object, member string) bool {
  node = stripParens(node)
  if node == nil {
    return false
  }
  parts, ok := referenceMemberParts(node)
  return ok && parts.staticKey != nil && !parts.private && *parts.staticKey == member &&
    readsGlobal(ctx, parts.object, object) != ""
}

// isAmbientDeclaration reports whether node only states that something exists.
func isAmbientDeclaration(node *shimast.Node) bool {
  for ; node != nil; node = node.Parent {
    if node.Flags&shimast.NodeFlagsAmbient != 0 || node.ModifierFlags()&shimast.ModifierFlagsAmbient != 0 {
      return true
    }
  }
  return false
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
