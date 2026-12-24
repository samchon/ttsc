package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type vitestExpectExpect struct{}
type vitestNoConditionalExpect struct{}
type vitestNoConditionalTests struct{}
type vitestNoDisabledTests struct{}
type vitestNoDoneCallback struct{}
type vitestNoFocusedTests struct{}
type vitestNoIdenticalTitle struct{}
type vitestNoStandaloneExpect struct{}
type vitestNoTestReturnStatement struct{}
type vitestPreferToHaveLength struct{}
type vitestValidDescribeCallback struct{}
type vitestValidExpect struct{}
type vitestValidTitle struct{}

func (vitestExpectExpect) Name() string { return "vitest/expect-expect" }
func (vitestExpectExpect) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (vitestExpectExpect) Check(ctx *Context, node *shimast.Node) {
  if isCalleeOfCall(node) || !vitestCallInfoOf(ctx, node).isTest() {
    return
  }
  body := vitestCallbackBody(node.AsCallExpression())
  if body == nil || bodyAsserts(ctx, unitTestTool, body, "expect", "expectTypeOf", "assert") {
    return
  }
  ctx.Report(node, "Test has no expectation.")
}

func (vitestNoConditionalExpect) Name() string { return "vitest/no-conditional-expect" }
func (vitestNoConditionalExpect) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (vitestNoConditionalExpect) Check(ctx *Context, node *shimast.Node) {
  if !vitestIsExpectCall(ctx, node) || enclosingTestBlock(ctx, node, vitestBlockOf) != testBlockTest {
    return
  }
  if runsConditionally(ctx, node, vitestBlockOf, vitestLoopKinds...) {
    ctx.Report(node, "Avoid calling expect conditionally.")
  }
}

func (vitestNoConditionalTests) Name() string { return "vitest/no-conditional-tests" }
func (vitestNoConditionalTests) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (vitestNoConditionalTests) Check(ctx *Context, node *shimast.Node) {
  if isCalleeOfCall(node) || !vitestCallInfoOf(ctx, node).testLike {
    return
  }
  if vitestHasConditionalAncestorBeforeFunction(node) {
    ctx.Report(node, "Do not declare Vitest tests conditionally.")
  }
}

func (vitestNoDisabledTests) Name() string { return "vitest/no-disabled-tests" }
func (vitestNoDisabledTests) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (vitestNoDisabledTests) Check(ctx *Context, node *shimast.Node) {
  info := vitestCallInfoOf(ctx, node)
  if !info.testLike || isCalleeOfCall(node) {
    return
  }
  if info.has("skip") || info.has("todo") || info.root == "xit" || info.root == "xtest" || info.root == "xdescribe" {
    ctx.Report(node, "Disabled Vitest test.")
  }
}

func (vitestNoDoneCallback) Name() string { return "vitest/no-done-callback" }
func (vitestNoDoneCallback) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (vitestNoDoneCallback) Check(ctx *Context, node *shimast.Node) {
  info := vitestCallInfoOf(ctx, node)
  if !info.isTest() && !info.isHook() || info.takesRow() || isCalleeOfCall(node) {
    return
  }
  fn := vitestCallbackFunction(node.AsCallExpression())
  if fn == nil || len(fn.Parameters()) == 0 {
    return
  }
  // Vitest passes its context object here. Only a parameter that the callback
  // uses as a function, or names `done`, expects a completion callback.
  name := jestParameterName(fn.Parameters()[0])
  if name == "done" || name != "" && containsCall(fn.Body(), func(inner *shimast.CallExpression) bool {
    return identifierText(stripParens(inner.Expression)) == name
  }) {
    ctx.Report(fn.Parameters()[0], "Do not use done callbacks in Vitest tests or hooks.")
  }
}

func (vitestNoFocusedTests) Name() string { return "vitest/no-focused-tests" }
func (vitestNoFocusedTests) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (vitestNoFocusedTests) Check(ctx *Context, node *shimast.Node) {
  info := vitestCallInfoOf(ctx, node)
  if !info.testLike || isCalleeOfCall(node) {
    return
  }
  if info.has("only") || info.root == "fit" || info.root == "fdescribe" {
    ctx.Report(node, "Unexpected focused Vitest test.")
  }
}

func (vitestNoIdenticalTitle) Name() string { return "vitest/no-identical-title" }
func (vitestNoIdenticalTitle) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (vitestNoIdenticalTitle) Check(ctx *Context, _ *shimast.Node) {
  type declared struct {
    suite *shimast.Node
    tests bool
    title string
  }
  seen := map[declared]bool{}
  forEachTestCall(ctx, unitTestTool, func(node *shimast.Node, call *shimast.CallExpression, _ []string) {
    info := vitestCallInfoOf(ctx, node)
    title := vitestTitleArg(call)
    text := stringLiteralText(stripParens(title))
    // The row of a table completes the title.
    if !info.testLike || text == "" || info.takesRow() || isCalleeOfCall(node) {
      return
    }
    suite := vitestEnclosingDeclaration(ctx, node)
    if suite != nil && !vitestCallInfoOf(ctx, suite).isDescribe() {
      return
    }
    key := declared{suite: suite, tests: info.isTest(), title: text}
    if seen[key] {
      ctx.Report(title, "Duplicate Vitest title '"+text+"'.")
    }
    seen[key] = true
  })
}

func (vitestNoStandaloneExpect) Name() string { return "vitest/no-standalone-expect" }
func (vitestNoStandaloneExpect) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (vitestNoStandaloneExpect) Check(ctx *Context, node *shimast.Node) {
  if vitestIsExpectCall(ctx, node) && runsWithoutTest(ctx, node, vitestBlockOf) {
    ctx.Report(node, "Expect must be inside a Vitest test or hook.")
  }
}

func (vitestNoTestReturnStatement) Name() string { return "vitest/no-test-return-statement" }
func (vitestNoTestReturnStatement) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindReturnStatement}
}
func (vitestNoTestReturnStatement) Check(ctx *Context, node *shimast.Node) {
  if node.AsReturnStatement().Expression != nil && vitestIsInsideTestFunction(ctx, node) {
    ctx.Report(node, "Do not return from Vitest tests.")
  }
}

func (vitestPreferToHaveLength) Name() string { return "vitest/prefer-to-have-length" }
func (vitestPreferToHaveLength) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (vitestPreferToHaveLength) Check(ctx *Context, node *shimast.Node) {
  chain := testChainOf(ctx, unitTestTool, node)
  if len(chain) == 0 {
    return
  }
  switch chain[len(chain)-1] {
  case "toBe", "toEqual", "toStrictEqual":
  default:
    return
  }
  expectCall := matchedExpectCall(ctx, node.Expression(), vitestIsExpectSubjectCall)
  if expectCall != nil && readsLength(callArgument(expectCall, 0)) {
    ctx.Report(node, "Use toHaveLength() instead of asserting on .length.")
  }
}

func (vitestValidDescribeCallback) Name() string { return "vitest/valid-describe-callback" }
func (vitestValidDescribeCallback) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (vitestValidDescribeCallback) Check(ctx *Context, node *shimast.Node) {
  info := vitestCallInfoOf(ctx, node)
  if !info.isDescribe() || info.has("todo") || isCalleeOfCall(node) {
    return
  }
  fn := vitestCallbackFunction(node.AsCallExpression())
  if fn == nil {
    ctx.Report(node, "Describe must receive a callback function.")
    return
  }
  reportDescribeCallback(ctx, fn, info.takesRow(), "Vitest")
}

func (vitestValidExpect) Name() string { return "vitest/valid-expect" }
func (vitestValidExpect) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (vitestValidExpect) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if !vitestIsExpectSubjectCall(ctx, node) {
    return
  }
  if (call.Arguments == nil || len(call.Arguments.Nodes) == 0) && call.TypeArguments == nil {
    ctx.Report(node, "Expect requires an argument.")
    return
  }
  use := expectUseOf(node)
  if use.call == nil {
    ctx.Report(node, "Expect must be followed by a matcher call.")
    return
  }
  // These retry, so each of their matchers returns a promise.
  if info := vitestCallInfoOf(ctx, node); info.has("poll") || info.has("element") {
    use.promised = true
  }
  if use.promised && !isAssertionHandled(ctx, use.call) {
    ctx.Report(use.call, "Await or return the promise of this Vitest assertion.")
  }
}

func (vitestValidTitle) Name() string { return "vitest/valid-title" }
func (vitestValidTitle) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (vitestValidTitle) Check(ctx *Context, node *shimast.Node) {
  info := vitestCallInfoOf(ctx, node)
  if !info.testLike || isCalleeOfCall(node) {
    return
  }
  if title := vitestTitleArg(node.AsCallExpression()); title != nil {
    reportTestTitle(ctx, node, title, "Vitest", info.root)
  }
}

type vitestCallInfo struct {
  root     string
  mods     []string
  testLike bool
}

func (i vitestCallInfo) has(mod string) bool {
  for _, item := range i.mods {
    if item == mod {
      return true
    }
  }
  return false
}

// takesRow reports whether the callback gets a row of a table.
func (i vitestCallInfo) takesRow() bool {
  return i.has("each") || i.has("for")
}

func (i vitestCallInfo) isTest() bool {
  switch i.root {
  case "test", "it", "fit", "xit", "xtest":
    return true
  }
  return false
}

func (i vitestCallInfo) isDescribe() bool {
  switch i.root {
  case "describe", "suite", "fdescribe", "xdescribe":
    return true
  }
  return false
}

func (i vitestCallInfo) isHook() bool {
  switch i.root {
  case "beforeAll", "beforeEach", "afterAll", "afterEach":
    return true
  }
  return false
}

// vitestCallInfoOf returns what a call of Vitest is for. It is empty for every
// other call, and for one with a member whose name the source does not tell.
func vitestCallInfoOf(ctx *Context, call *shimast.Node) vitestCallInfo {
  chain := testChainOf(ctx, unitTestTool, call)
  if len(chain) == 0 || callChainHasUnknown(chain) {
    return vitestCallInfo{}
  }
  root, mods := chain[0], chain[1:]
  if len(mods) != 0 {
    switch last := mods[len(mods)-1]; last {
    case "extend", "override", "scoped":
      // These make or change a test function and declare no test.
      return vitestCallInfo{}
    case "beforeAll", "beforeEach", "afterAll", "afterEach":
      // An extended test function carries the hooks that know its fixtures.
      return vitestCallInfo{root: last}
    }
  }
  info := vitestCallInfo{root: root, mods: mods}
  info.testLike = info.isTest() || info.isDescribe()
  return info
}

// vitestBlockOf names the block a call of Vitest opens.
func vitestBlockOf(ctx *Context, call *shimast.Node) testBlock {
  switch info := vitestCallInfoOf(ctx, call); {
  case info.isTest():
    return testBlockTest
  case info.isDescribe():
    return testBlockDescribe
  case info.isHook():
    return testBlockHook
  }
  return testBlockNone
}

// vitestEnclosingDeclaration returns the call around node that declares a test or
// a suite, or nil.
func vitestEnclosingDeclaration(ctx *Context, node *shimast.Node) *shimast.Node {
  for cur := node.Parent; cur != nil; cur = cur.Parent {
    if cur.Kind == shimast.KindCallExpression && vitestCallInfoOf(ctx, cur).testLike {
      return cur
    }
  }
  return nil
}

// vitestLoopKinds are the loops the rules about conditions take for one: their
// bodies may run no time at all.
var vitestLoopKinds = []shimast.Kind{
  shimast.KindForStatement,
  shimast.KindForInStatement,
  shimast.KindForOfStatement,
  shimast.KindWhileStatement,
}

func vitestTitleArg(call *shimast.CallExpression) *shimast.Node {
  if call == nil || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return nil
  }
  return call.Arguments.Nodes[0]
}

func vitestCallbackFunction(call *shimast.CallExpression) *shimast.Node {
  if call == nil || call.Arguments == nil {
    return nil
  }
  for i := len(call.Arguments.Nodes) - 1; i >= 0; i-- {
    arg := stripParens(call.Arguments.Nodes[i])
    if arg == nil {
      continue
    }
    switch arg.Kind {
    case shimast.KindArrowFunction, shimast.KindFunctionExpression:
      return arg
    }
  }
  return nil
}

func vitestCallbackBody(call *shimast.CallExpression) *shimast.Node {
  fn := vitestCallbackFunction(call)
  if fn == nil {
    return nil
  }
  return fn.Body()
}

func vitestIsExpectCall(ctx *Context, call *shimast.Node) bool {
  return vitestIsExpectSubjectCall(ctx, call) || vitestCallInfoOf(ctx, call).root == "assert"
}

// vitestIsExpectSubjectCall reports whether node hands `expect` the value that a
// matcher then checks.
func vitestIsExpectSubjectCall(ctx *Context, node *shimast.Node) bool {
  info := vitestCallInfoOf(ctx, node)
  switch info.root {
  case "expect":
    if len(info.mods) == 1 {
      switch info.mods[0] {
      case "soft", "poll", "element":
        return true
      }
    }
    return len(info.mods) == 0
  case "expectTypeOf":
    return len(info.mods) == 0
  }
  return false
}

// vitestIsInsideTestFunction reports whether node belongs to the callback of a
// test itself, not to a function inside it.
func vitestIsInsideTestFunction(ctx *Context, node *shimast.Node) bool {
  fn := nearestFunction(node)
  if fn == nil {
    return false
  }
  _, parent := outsideWrappers(fn)
  return parent != nil && parent.Kind == shimast.KindCallExpression && vitestCallInfoOf(ctx, parent).isTest()
}

func vitestHasConditionalAncestorBeforeFunction(node *shimast.Node) bool {
  for p := node.Parent; p != nil; p = p.Parent {
    if vitestIsConditionalNode(p) {
      return true
    }
    if isFunctionLikeKind(p) {
      return false
    }
  }
  return false
}

func vitestIsConditionalNode(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindIfStatement,
    shimast.KindConditionalExpression,
    shimast.KindSwitchStatement,
    shimast.KindForStatement,
    shimast.KindForInStatement,
    shimast.KindForOfStatement,
    shimast.KindWhileStatement,
    shimast.KindDoStatement:
    return true
  }
  return false
}

func init() {
  Register(vitestExpectExpect{})
  Register(vitestNoConditionalExpect{})
  Register(vitestNoConditionalTests{})
  Register(vitestNoDisabledTests{})
  Register(vitestNoDoneCallback{})
  Register(vitestNoFocusedTests{})
  Register(vitestNoIdenticalTitle{})
  Register(vitestNoStandaloneExpect{})
  Register(vitestNoTestReturnStatement{})
  Register(vitestPreferToHaveLength{})
  Register(vitestValidDescribeCallback{})
  Register(vitestValidExpect{})
  Register(vitestValidTitle{})
}
