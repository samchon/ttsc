// This file decides for every rule whether a name stands for a global value.
//
// The answer comes from the scopes of the file alone, so a rule needs no type
// checker for it. A name that the file declares or imports as a value is not the
// global. One that an ambient declaration only says to exist is. A type of the
// same name decides nothing for a value, and a value nothing for a type.
package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// isGlobalObject reports whether node reads the global object: by one of names,
// through a member such as `window.window`, or as `this` at the top of a script.
func isGlobalObject(ctx *Context, node *shimast.Node, names ...string) bool {
  node = stripParens(node)
  if node == nil {
    return false
  }
  if node.Kind == shimast.KindThisKeyword {
    return ctx.File.ExternalModuleIndicator == nil && thisOwner(node) == nil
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

// readsBareGlobal reports whether node reads the global called name by that name
// alone, for the rules that leave `globalThis.name` out.
func readsBareGlobal(ctx *Context, node *shimast.Node, name string) bool {
  node = stripParens(node)
  return identifierText(node) == name && namesGlobal(ctx, node)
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

// readsGlobalType returns the name in names of the global type that a type
// reference reads, or "". Any type of that name in the file hides the global one,
// also an ambient one, and an import does, whatever its module exports.
func readsGlobalType(ctx *Context, reference *shimast.Node, names ...string) string {
  typeName := referencedTypeName(reference)
  name := identifierText(typeName)
  if !slices.Contains(names, name) || lexicalScopesOf(ctx, typeName).typeOf(typeName) != nil {
    return ""
  }
  return name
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

// globalMemberName returns the name of the member that node reads from the
// global named object, or "" when node is another expression.
func globalMemberName(ctx *Context, node *shimast.Node, object string) string {
  node = stripParens(node)
  if node == nil {
    return ""
  }
  parts, ok := referenceMemberParts(node)
  if !ok || parts.staticKey == nil || parts.private || readsGlobal(ctx, parts.object, object) == "" {
    return ""
  }
  return *parts.staticKey
}

// readsProcess reports whether node reads the `process` of Node.
func readsProcess(ctx *Context, node *shimast.Node) bool {
  return readsNodeGlobal(ctx, node, "process", "process")
}

// readsBuffer reports whether node reads the `Buffer` of Node.
func readsBuffer(ctx *Context, node *shimast.Node) bool {
  return readsNodeGlobal(ctx, node, "Buffer", "buffer", "Buffer")
}

// readsNodeGlobal reports whether node reads the global name of Node, either as
// a global or as the member at path of the Node module that gives the same
// value, as `import { Buffer } from "node:buffer"` does.
func readsNodeGlobal(ctx *Context, node *shimast.Node, name, module string, path ...string) bool {
  if readsGlobal(ctx, node, name) != "" {
    return true
  }
  source := modulePathOf(ctx, node)
  return source != nil && strings.TrimPrefix(source.module, "node:") == module && slices.Equal(source.path, path)
}

// readsUndefined reports whether node is the name `undefined`. The name alone
// decides: a scope that gives it another value is what
// `no-shadow-restricted-names` reports.
func readsUndefined(node *shimast.Node) bool {
  return identifierText(stripParens(node)) == "undefined"
}

// readsRequire reports whether node is the name `require`. The name alone
// decides: a file that makes its own by `createRequire` loads modules with it
// too. A rule about the global loader asks readsBareGlobal.
func readsRequire(node *shimast.Node) bool {
  return identifierText(stripParens(node)) == "require"
}

// readsParseInt reports whether node reads `parseInt` or `Number.parseInt`.
func readsParseInt(ctx *Context, node *shimast.Node) bool {
  return readsGlobal(ctx, node, "parseInt") != "" || readsGlobalMember(ctx, node, "Number", "parseInt")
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
