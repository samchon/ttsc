// unicorn/prefer-single-call: `xs.push(1); xs.push(2);` repeats the
// `xs.push` lookup and the call dispatch for what is conceptually one
// "append these values" operation. Variadic methods like `push` and
// `unshift` accept multiple arguments so authors can collapse consecutive
// calls into one when method identity, receiver stability and argument
// evaluation permit it. For unshift, reverse the argument groups of the
// calls while preserving each group's internal order; this may reorder
// evaluations. This report-only rule does not certify that transformation.
//
// AST-only: visit every node that holds statements (a file, a block, a
// namespace body, a `case` or `default` clause), scan the statement
// list for any pair of consecutive `ExpressionStatement`s whose
// expressions are `CallExpression`s targeting
// `PropertyAccess(<sameReceiverText>, <sameMethod>)` where the method
// is one of the variadic appenders: `push`, `unshift`, and `add` and `remove` of
// a `classList`. Receivers match when they are the same
// chain of names (e.g. `obj.list`); a receiver that is a call may be another
// array each time. `push` on a stream takes one chunk and is left alone. The
// global `importScripts` takes several scripts as well.
// Report on the second statement so the diagnostic anchors to the redundant
// call.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-single-call.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferSingleCall struct{}

func (unicornPreferSingleCall) Name() string { return "unicorn/prefer-single-call" }
func (unicornPreferSingleCall) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindBlock, shimast.KindSourceFile, shimast.KindModuleBlock,
    shimast.KindCaseClause, shimast.KindDefaultClause,
  }
}
func (unicornPreferSingleCall) Check(ctx *Context, node *shimast.Node) {
  stmts := node.Statements()
  for i := 1; i < len(stmts); i++ {
    currReceiver, currMethod := unicornPreferSingleCallExtract(ctx, stmts[i])
    if currReceiver == nil {
      continue
    }
    prevReceiver, prevMethod := unicornPreferSingleCallExtract(ctx, stmts[i-1])
    if prevMethod != currMethod || !sameReferenceExpression(prevReceiver, currReceiver) {
      continue
    }
    message := "Consider combining consecutive `" + currMethod + "` calls after verifying method identity, receiver stability and argument evaluation."
    if currMethod == "unshift" {
      message += " Reverse the call argument groups while preserving the order within each group."
    }
    ctx.Report(stmts[i], message)
  }
}

// unicornPreferSingleCallExtract returns the receiver and the method of a
// statement of the shape `<receiver>.<method>(…);` where `method` is one of the
// variadic appenders the rule targets, or nil for any other shape. The receiver
// of `importScripts(…);` is that name.
func unicornPreferSingleCallExtract(ctx *Context, stmt *shimast.Node) (*shimast.Node, string) {
  if stmt == nil || stmt.Kind != shimast.KindExpressionStatement {
    return nil, ""
  }
  call := stripParens(stmt.Expression())
  if call == nil || call.Kind != shimast.KindCallExpression {
    return nil, ""
  }
  callee := stripParens(call.Expression())
  if callee.Kind != shimast.KindPropertyAccessExpression {
    if readsBareGlobal(ctx, callee, "importScripts") {
      return callee, "importScripts"
    }
    return nil, ""
  }
  receiver, method := callee.Expression(), identifierText(callee.Name())
  switch method {
  case "unshift":
  case "push":
    if unicornPushesOneChunk(ctx, receiver) {
      return nil, ""
    }
  case "add", "remove":
    if _, list, ok := propertyAccessParts(receiver); !ok || list != "classList" || hasQuestionDot(callee) || hasQuestionDot(call) {
      return nil, ""
    }
  default:
    return nil, ""
  }
  return receiver, method
}

// unicornPushesOneChunk reports whether receiver is a stream by its name. The
// `push` of a stream takes one chunk, and that of `this` may be its own.
func unicornPushesOneChunk(ctx *Context, receiver *shimast.Node) bool {
  receiver = stripParens(receiver)
  if receiver.Kind == shimast.KindThisKeyword {
    return true
  }
  if receiver.Kind != shimast.KindPropertyAccessExpression {
    switch identifierText(receiver) {
    case "stream", "stdin", "stdout", "stderr":
      return true
    }
    return false
  }
  owner := stripParens(receiver.Expression())
  switch identifierText(receiver.Name()) {
  case "stream":
    return owner.Kind == shimast.KindThisKeyword
  case "stdin", "stdout", "stderr":
    return readsProcess(ctx, owner)
  }
  return false
}

func init() {
  Register(unicornPreferSingleCall{})
}
