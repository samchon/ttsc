// unicorn/prefer-event-target: Node's `EventEmitter` is the legacy
// event API. The browser and modern Node (`>=15`) both ship the
// standard `EventTarget` interface, which works in both runtimes
// without a polyfill. Code that needs to run in both should prefer
// `EventTarget` so it stays portable.
//
// Visit `NewExpression` and every class, and match a callee or a superclass that
// is one name for the `EventEmitter` of `node:events`, or an `EventEmitter` the
// file declares nothing for. The qualified `new events.EventEmitter()` is left
// alone, as upstream does, and so is the `EventEmitter` of another library.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-event-target.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferEventTarget struct{}

func (unicornPreferEventTarget) Name() string { return "unicorn/prefer-event-target" }
func (unicornPreferEventTarget) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNewExpression, shimast.KindClassDeclaration, shimast.KindClassExpression}
}
func (unicornPreferEventTarget) Check(ctx *Context, node *shimast.Node) {
  emitter, reported := superclassExpression(node), node
  if node.Kind == shimast.KindNewExpression {
    emitter = node.Expression()
  } else {
    reported = emitter
  }
  if identifierText(emitter) == "" {
    return
  }
  // The module `events` is the class itself and also exports it by name.
  if !readsNodeGlobal(ctx, emitter, "EventEmitter", "events") &&
    !readsNodeGlobal(ctx, emitter, "EventEmitter", "events", "EventEmitter") {
    return
  }
  ctx.Report(reported, "Prefer `EventTarget` over `EventEmitter` when sharing code between Node and the browser.")
}

func init() {
  Register(unicornPreferEventTarget{})
}
