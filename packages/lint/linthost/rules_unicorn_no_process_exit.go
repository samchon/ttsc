// unicorn/no-process-exit: calling `process.exit(...)` short-circuits the
// Node runtime before pending I/O, timers, or microtasks drain, which
// turns ordinary error paths into silent data loss. The rule pushes
// authors toward throwing or returning a non-zero status so the host
// process owns the termination decision.
//
// Three places own that decision and are allowed: a file with a hashbang, which
// is a command, a handler of `process.on` or `process.once`, and a file that
// loads `worker_threads`, where the call ends the thread. `process` is the
// global or the module of that name.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-process-exit.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornNoProcessExit struct{}

func (unicornNoProcessExit) Name() string { return "unicorn/no-process-exit" }
func (unicornNoProcessExit) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornNoProcessExit) Check(ctx *Context, node *shimast.Node) {
  if unicornProcessMethod(ctx, node) != "exit" || strings.HasPrefix(ctx.File.Text(), "#!") {
    return
  }
  for outer := node.Parent; outer != nil; outer = outer.Parent {
    if outer.Kind == shimast.KindCallExpression {
      switch unicornProcessMethod(ctx, outer) {
      case "on", "once":
        return
      }
    }
  }
  if unicornLoadsWorkerThreads(ctx) {
    return
  }
  ctx.Report(node, "Don't use `process.exit()`. Throw an error or return a non-zero status instead.")
}

// unicornProcessMethod returns the method of `process` that a call runs, or "".
func unicornProcessMethod(ctx *Context, call *shimast.Node) string {
  callee, ok := referenceMemberParts(stripParens(call.Expression()))
  if !ok || callee.staticKey == nil || callee.private {
    return ""
  }
  switch *callee.staticKey {
  case "exit", "on", "once":
  default:
    return ""
  }
  if !readsProcess(ctx, callee.object) {
    return ""
  }
  return *callee.staticKey
}

type unicornLoadsWorkerThreadsKey struct{}

// unicornLoadsWorkerThreads reports whether the file imports or requires
// `worker_threads`. The calls of the file answer it once, and not for each
// `process.exit()` (#2940).
func unicornLoadsWorkerThreads(ctx *Context) bool {
  if cached, ok := ctx.fileValue(unicornLoadsWorkerThreadsKey{}); ok {
    return cached.(bool)
  }
  loads := false
  see := func(module string) {
    loads = loads || module == "worker_threads" || module == "node:worker_threads"
  }
  forEachFileNode(ctx, shimast.KindImportDeclaration, func(node *shimast.Node) {
    see(stringLiteralText(node.AsImportDeclaration().ModuleSpecifier))
  })
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    if module, ok := requireExpressionModule(node); ok {
      see(module)
    }
  })
  ctx.setFileValue(unicornLoadsWorkerThreadsKey{}, loads)
  return loads
}

func init() {
  Register(unicornNoProcessExit{})
}
