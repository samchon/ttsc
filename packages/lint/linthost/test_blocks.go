package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// testBlock is what a test runner does with a callback.
type testBlock int

const (
  // testBlockNone runs while the file loads.
  testBlockNone testBlock = iota
  // testBlockHelper runs wherever the function is called.
  testBlockHelper
  testBlockDescribe
  testBlockHook
  testBlockTest
)

// testBlockOf names the block a call of one runner opens with its callback. It
// answers testBlockNone for every other call.
type testBlockOf func(ctx *Context, call *shimast.Node) testBlock

// isCalleeOfCall reports whether another call calls what this one returns, as
// `test.each(table)` in `test.each(table)("title", callback)`.
func isCalleeOfCall(node *shimast.Node) bool {
  child, parent := outsideWrappers(node)
  return parent != nil && parent.Kind == shimast.KindCallExpression && parent.AsCallExpression().Expression == child
}

// testFunctionMakers are the members of a test or suite function that take a
// table or a condition and return the function to call with the title. Bun has
// all of them, and the other runners some.
var testFunctionMakers = []string{"concurrentIf", "each", "failingIf", "for", "if", "runIf", "serialIf", "skipIf", "todoIf"}

// madeTestFunction ends the path of a variable that holds what one of
// testFunctionMakers returned. A variable that holds the member itself has the
// same path without it.
const madeTestFunction = "()"

// makesTestFunction reports whether a call with a chain that starts at a test or
// suite function declares nothing yet, as `test.each(table)`. What it returns may
// be called at once, kept in a variable or asked for another member.
func makesTestFunction(chain []string, call *shimast.Node) bool {
  if isCalleeOfCall(call) {
    return true
  }
  switch unwrapReferenceExpression(call.Expression()).Kind {
  case shimast.KindCallExpression, shimast.KindTaggedTemplateExpression:
    // The chain leaves out that the member was called here.
    return false
  }
  return slices.Contains(testFunctionMakers, chain[len(chain)-1])
}

// callArgument returns the argument at index without its parentheses, or nil when
// the call has none there.
func callArgument(call *shimast.CallExpression, index int) *shimast.Node {
  if call == nil || call.Arguments == nil || index < 0 || index >= len(call.Arguments.Nodes) {
    return nil
  }
  return stripParens(call.Arguments.Nodes[index])
}

// callbackArgument returns the first argument that is a function where it stands,
// or nil.
func callbackArgument(call *shimast.CallExpression) *shimast.Node {
  if call == nil || call.Arguments == nil {
    return nil
  }
  for _, argument := range call.Arguments.Nodes {
    if argument = stripParens(argument); isFunctionLikeKind(argument) {
      return argument
    }
  }
  return nil
}

// outsideWrappers climbs the parentheses and type assertions around node. It
// returns the outermost of them, or node, with its parent.
func outsideWrappers(node *shimast.Node) (*shimast.Node, *shimast.Node) {
  child, parent := node, node.Parent
  for parent != nil && unwrapReferenceExpression(parent) != parent {
    child, parent = parent, parent.Parent
  }
  return child, parent
}

// enclosingTestBlock returns the block that runs node. The callback of another
// call belongs to the block around that call, and so does a function called
// where it is written.
func enclosingTestBlock(ctx *Context, node *shimast.Node, blockOf testBlockOf) testBlock {
  helper := false
  for fn := nearestFunction(node); fn != nil; fn = nearestFunction(fn) {
    child, parent := outsideWrappers(fn)
    if parent == nil || parent.Kind != shimast.KindCallExpression {
      helper = true
      continue
    }
    if parent.Expression() == child {
      continue
    }
    switch block := blockOf(ctx, parent); block {
    case testBlockNone:
    case testBlockDescribe:
      if helper {
        return testBlockHelper
      }
      return block
    default:
      return block
    }
  }
  if helper {
    return testBlockHelper
  }
  return testBlockNone
}

// runsWithoutTest reports whether node runs while the file loads, so that no
// test or hook owns its failure.
func runsWithoutTest(ctx *Context, node *shimast.Node, blockOf testBlockOf) bool {
  block := enclosingTestBlock(ctx, node, blockOf)
  return block == testBlockNone || block == testBlockDescribe
}

// runsConditionally reports whether a branch between node and the callback of
// its test can skip node. The kinds are branches besides those every runner's
// rule names.
func runsConditionally(ctx *Context, node *shimast.Node, blockOf testBlockOf, kinds ...shimast.Kind) bool {
  for child, parent := node, node.Parent; parent != nil; child, parent = parent, parent.Parent {
    if decidesBranch(child, parent) {
      continue
    }
    switch parent.Kind {
    case shimast.KindIfStatement, shimast.KindConditionalExpression, shimast.KindSwitchStatement, shimast.KindCatchClause:
      return true
    case shimast.KindBinaryExpression:
      binary := parent.AsBinaryExpression()
      if binary.Right == child && binary.OperatorToken != nil {
        switch binary.OperatorToken.Kind {
        case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
          return true
        }
      }
    }
    for _, kind := range kinds {
      if parent.Kind == kind {
        return true
      }
    }
    if isFunctionLikeKind(parent) {
      if _, taker := outsideWrappers(parent); taker != nil && taker.Kind == shimast.KindCallExpression {
        if blockOf(ctx, taker) == testBlockTest {
          return false
        }
        if _, name, member := callChainStep(unwrapReferenceExpression(taker.Expression())); member && name == "catch" {
          // The promise may never reject.
          return true
        }
      }
    }
  }
  return false
}

// decidesBranch reports whether child is the part of a branch or loop that runs
// whenever the statement does, as the condition of an `if`.
func decidesBranch(child, parent *shimast.Node) bool {
  switch parent.Kind {
  case shimast.KindIfStatement, shimast.KindSwitchStatement, shimast.KindWhileStatement,
    shimast.KindForInStatement, shimast.KindForOfStatement:
    return parent.Expression() == child
  case shimast.KindConditionalExpression:
    return parent.AsConditionalExpression().Condition == child
  case shimast.KindForStatement:
    loop := parent.AsForStatement()
    return loop.Initializer == child || loop.Condition == child
  }
  return false
}

// reportTestTitle reports what is wrong with the title of call, which declares a
// test or a suite of runner with the function named block. The run completes a
// template or a concatenation with a text, so the source tells nothing about it.
func reportTestTitle(ctx *Context, call, title *shimast.Node, runner, block string) {
  title = stripParens(title)
  if !isPlainText(title) {
    if !spellsText(title) {
      ctx.Report(title, runner+" title must be a string.")
    }
    return
  }
  text := stringLiteralText(title)
  if text == "" {
    ctx.Report(call, runner+" title must not be empty.")
    return
  }
  if strings.TrimSpace(text) != text {
    ctx.Report(title, runner+" title must not start or end with a space.")
  }
  // `fit` and `xit` declare an `it`.
  if block[0] == 'f' || block[0] == 'x' {
    block = block[1:]
  }
  if first, _, _ := strings.Cut(text, " "); strings.ToLower(first) == block {
    ctx.Report(title, runner+" title must not repeat `"+block+"`.")
  }
}

// isPlainText reports whether node is a string or a template without a value in
// it.
func isPlainText(node *shimast.Node) bool {
  return node.Kind == shimast.KindStringLiteral || node.Kind == shimast.KindNoSubstitutionTemplateLiteral
}

// spellsText reports whether node is a string literal, a template or a
// concatenation with one of them.
func spellsText(node *shimast.Node) bool {
  node = stripParens(node)
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral, shimast.KindTemplateExpression:
    return true
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    return binary.OperatorToken.Kind == shimast.KindPlusToken && (spellsText(binary.Left) || spellsText(binary.Right))
  }
  return false
}

// reportDescribeCallback reports what a runner ignores in the callback of a
// suite: its promise, its parameters and what it returns. A table gives the
// callback its row.
func reportDescribeCallback(ctx *Context, callback *shimast.Node, takesRow bool, runner string) {
  if hasAsyncModifier(callback) {
    ctx.Report(callback, runner+" describe callback must not be async.")
  }
  if !takesRow {
    for _, parameter := range callback.Parameters() {
      // `this` only types the function.
      if jestParameterName(parameter) != "this" {
        ctx.Report(parameter, runner+" describe callback must not take parameters.")
        break
      }
    }
  }
  body := callback.Body()
  if body == nil {
    return
  }
  if body.Kind != shimast.KindBlock {
    if unwrapReferenceExpression(body).Kind == shimast.KindCallExpression {
      ctx.Report(callback, runner+" describe callback must not return a value.")
    }
    return
  }
  for _, statement := range parentStatements(body) {
    if statement.Kind == shimast.KindReturnStatement && statement.AsReturnStatement().Expression != nil {
      ctx.Report(statement, runner+" describe callback must not return a value.")
    }
  }
}

// expectUse is what the source reads from the result of one call of `expect`.
type expectUse struct {
  // last is the last member read, or the call of `expect`.
  last *shimast.Node
  // matcher is the name of that member unless it only leads to a matcher.
  matcher string
  // call calls the matcher.
  call *shimast.Node
  // promised reports whether `resolves` or `rejects` makes it a promise.
  promised bool
}

func expectUseOf(expect *shimast.Node) expectUse {
  use := expectUse{last: expect}
  child, parent := outsideWrappers(expect)
  for parent != nil {
    name := ""
    switch parent.Kind {
    case shimast.KindPropertyAccessExpression:
      name = identifierText(parent.Name())
    case shimast.KindElementAccessExpression:
      access := parent.AsElementAccessExpression()
      if access.Expression != child {
        return use
      }
      if name = stringLiteralText(stripParens(access.ArgumentExpression)); name == "" {
        name = "[]"
      }
    case shimast.KindCallExpression:
      if use.matcher != "" && parent.AsCallExpression().Expression == child {
        use.call = parent
      }
      return use
    default:
      return use
    }
    switch name {
    case "not":
      use.matcher = ""
    case "resolves", "rejects":
      use.matcher, use.promised = "", true
    default:
      use.matcher = name
    }
    use.last = parent
    child, parent = outsideWrappers(parent)
  }
  return use
}

// isAssertionHandled reports whether the test waits for the promise of a
// matcher, past the callbacks chained to it.
func isAssertionHandled(ctx *Context, call *shimast.Node) bool {
  for {
    _, parent := outsideWrappers(call)
    if parent == nil || !isCalleeOfCall(parent) {
      return isPromiseHandled(ctx, call)
    }
    switch _, name, _ := callChainStep(parent); name {
    case "then", "catch", "finally":
      _, call = outsideWrappers(parent)
    default:
      return isPromiseHandled(ctx, call)
    }
  }
}

// matchedExpectCall returns the call of `expect` whose result the matcher is
// read from, past `not`, `resolves` and `rejects`.
func matchedExpectCall(ctx *Context, matcher *shimast.Node, isExpect func(*Context, *shimast.Node) bool) *shimast.CallExpression {
  matcher = unwrapReferenceExpression(matcher)
  members := 0
  for ; matcher != nil; members++ {
    member, ok := referenceMemberParts(matcher)
    if !ok {
      break
    }
    matcher = unwrapReferenceExpression(member.object)
  }
  if members == 0 || !isExpect(ctx, matcher) {
    return nil
  }
  return matcher.AsCallExpression()
}

// readsLength reports whether node reads the member `length` of a value.
func readsLength(node *shimast.Node) bool {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return false
  }
  member, ok := referenceMemberParts(node)
  return ok && member.staticKey != nil && !member.private && *member.staticKey == "length"
}

// expectsNoThrow reports whether the chain of a matcher negates it, so there is
// no error whose message it could name.
func expectsNoThrow(chain []string) bool {
  return len(chain) > 1 && chain[len(chain)-2] == "not"
}
