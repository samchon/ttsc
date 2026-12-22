// unicorn/prefer-global-this: `window`, `self`, and `global` are
// environment-specific global aliases. Using them locks code to a
// single runtime (browser, worker, Node) and forces feature-detection
// boilerplate when the same code needs to run elsewhere. `globalThis`
// is the standardized cross-runtime alias and the canonical form for
// the same reference.
//
// AST-only: visit every `Identifier`. The rule fires only where the
// identifier reads or writes a value and no code of the file declares the
// name, so a parameter called `self` is not the global. Declared names,
// members, keys, labels and types do not stand for a value.
//
// An alias that says which runtime the code is for passes: `typeof window`,
// which `typeof globalThis` cannot replace, a computed member, and a member
// that only a window or only a worker has.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-global-this.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferGlobalThis struct{}

func (unicornPreferGlobalThis) Name() string { return "unicorn/prefer-global-this" }
func (unicornPreferGlobalThis) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindIdentifier}
}
func (unicornPreferGlobalThis) Check(ctx *Context, node *shimast.Node) {
  switch identifierText(node) {
  case "window", "self", "global":
  default:
    return
  }
  if !isValueReference(node) || namesOneRuntime(node) || !namesGlobal(ctx, node) {
    return
  }
  ctx.Report(node, "Prefer `globalThis` over `window` / `self` / `global`.")
}

// namesOneRuntime reports whether the use of a global alias depends on the
// runtime the alias belongs to.
func namesOneRuntime(alias *shimast.Node) bool {
  parent := alias.Parent
  switch parent.Kind {
  case shimast.KindTypeOfExpression:
    return true
  case shimast.KindElementAccessExpression:
    return parent.Expression() == alias
  case shimast.KindPropertyAccessExpression:
  default:
    return false
  }
  member := identifierText(parent.Name())
  switch identifierText(alias) {
  case "self":
    return isWorkerMember(member)
  case "window":
    if event, handler := strings.CutPrefix(member, "on"); handler && isWindowEvent(event) {
      return true
    }
    return isWindowMember(member) || passesWindowEvent(parent, member)
  }
  return false
}

// isWindowMember reports whether a member belongs to a window as such: its
// place, size, scroll position, bars and relatives.
func isWindowMember(name string) bool {
  switch name {
  case "name", "locationbar", "menubar", "personalbar", "scrollbars", "statusbar", "toolbar", "status",
    "close", "closed", "stop", "focus", "blur", "frames", "length", "top", "opener", "parent", "frameElement",
    "open", "originAgentCluster", "postMessage", "event", "screen", "visualViewport",
    "moveTo", "moveBy", "resizeTo", "resizeBy", "innerWidth", "innerHeight", "outerWidth", "outerHeight",
    "scrollX", "scrollY", "pageXOffset", "pageYOffset", "scroll", "scrollTo", "scrollBy",
    "screenX", "screenY", "screenLeft", "screenTop", "devicePixelRatio":
    return true
  }
  return false
}

// isWindowEvent reports whether a window itself receives an event.
func isWindowEvent(name string) bool {
  switch name {
  case "resize", "blur", "focus", "load", "scroll", "scrollend", "wheel", "beforeunload", "message", "messageerror",
    "pagehide", "pagereveal", "pageshow", "pageswap", "unload":
    return true
  }
  return false
}

// isWorkerMember reports whether a member belongs to the global scope of a
// worker.
func isWorkerMember(name string) bool {
  switch name {
  case "addEventListener", "removeEventListener", "dispatchEvent", "self", "location", "navigator", "onerror",
    "onlanguagechange", "onoffline", "ononline", "onrejectionhandled", "onunhandledrejection",
    "name", "postMessage", "onconnect":
    return true
  }
  return false
}

// passesWindowEvent reports whether access, a method of `window`, is called with
// an event that a window itself receives.
func passesWindowEvent(access *shimast.Node, method string) bool {
  call := access.Parent
  if call.Kind != shimast.KindCallExpression || call.Expression() != access || len(call.Arguments()) == 0 {
    return false
  }
  event := call.Arguments()[0]
  switch method {
  case "addEventListener", "removeEventListener":
  case "dispatchEvent":
    // `new Event("resize")`
    if event.Kind != shimast.KindNewExpression || len(event.Arguments()) == 0 {
      return false
    }
    event = event.Arguments()[0]
  default:
    return false
  }
  return isWindowEvent(stringLiteralText(event))
}

func init() {
  Register(unicornPreferGlobalThis{})
}
