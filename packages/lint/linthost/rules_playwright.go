package linthost

import (
  "fmt"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type playwrightRule struct {
  name string
  run  func(*Context, *shimast.Node)
}

func (r playwrightRule) Name() string           { return "playwright/" + r.name }
func (r playwrightRule) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (r playwrightRule) Check(ctx *Context, node *shimast.Node) {
  if r.run != nil {
    r.run(ctx, node)
  }
}

func playwrightChainText(chain []string) string {
  return strings.Join(chain, ".")
}

func isPlaywrightTestCall(chain []string) bool {
  if len(chain) == 0 || chain[0] != "test" {
    return false
  }
  for _, modifier := range chain[1:] {
    switch modifier {
    case "only", "skip", "fixme", "fail", "slow":
    default:
      // `test.describe.only` is a suite and `test.step.skip` a step.
      return false
    }
  }
  return true
}

// declaresPlaywrightTest reports whether the call declares a test. The modifiers
// also annotate the running test, as `test.skip(condition, "reason")` and
// `test.slow()` do. Only a title before the callback makes them a declaration.
func declaresPlaywrightTest(call *shimast.CallExpression, chain []string) bool {
  if !isPlaywrightTestCall(chain) || isCalleeOfCall(call.Expression.Parent) {
    return false
  }
  switch chain[len(chain)-1] {
  case "skip", "fixme", "fail", "slow":
    callback := playwrightCallbackArg(call)
    return callback != nil && callback != callArgument(call, 0)
  }
  return true
}

// isPlaywrightDescribeCall reports whether the chain opens a suite.
// `test.describe.configure` only sets the mode of the one around it.
func isPlaywrightDescribeCall(chain []string) bool {
  return len(chain) >= 2 && chain[0] == "test" && chain[1] == "describe" && chain[len(chain)-1] != "configure" &&
    !callChainHasUnknown(chain)
}

// playwrightBlockOf names the block a call of Playwright opens.
func playwrightBlockOf(ctx *Context, call *shimast.Node) testBlock {
  chain := testChainOf(ctx, playwrightTool, call)
  switch {
  case declaresPlaywrightTest(call.AsCallExpression(), chain):
    return testBlockTest
  case isPlaywrightDescribeCall(chain):
    return testBlockDescribe
  case isPlaywrightHookCall(chain):
    return testBlockHook
  }
  return testBlockNone
}

func isPlaywrightHookName(name string) bool {
  switch name {
  case "beforeEach", "afterEach", "beforeAll", "afterAll":
    return true
  }
  return false
}

func isPlaywrightHookCall(chain []string) bool {
  return len(chain) >= 2 && chain[0] == "test" && isPlaywrightHookName(chain[len(chain)-1])
}

// isExpectCallNode reports whether node hands the `expect` of Playwright the
// value that a matcher then checks.
func isExpectCallNode(ctx *Context, node *shimast.Node) bool {
  switch chain := testChainOf(ctx, playwrightTool, node); len(chain) {
  case 1:
    return chain[0] == "expect"
  case 2:
    return chain[0] == "expect" && (chain[1] == "soft" || chain[1] == "poll")
  }
  return false
}

// playwrightPageMethod returns the method that the call runs on a page or a frame
// of Playwright, or "". The name decides, since a fixture hands the page to each
// test.
func playwrightPageMethod(ctx *Context, call *shimast.CallExpression, chain []string) string {
  last := len(chain) - 1
  if last < 1 {
    return ""
  }
  callee, ok := referenceMemberParts(unwrapReferenceExpression(call.Expression))
  if !ok {
    return ""
  }
  object := unwrapReferenceExpression(callee.object)
  if object == nil {
    return ""
  }
  // `site.loginPage` is usually a page object, whose methods are its own.
  own := last == 1 || last == 2 && chain[0] == "this" || object.Kind == shimast.KindCallExpression
  if !namesPlaywrightPage(strings.TrimPrefix(chain[last-1], "#"), own) || isNoPlaywrightPage(ctx, object) {
    return ""
  }
  return chain[last]
}

// namesPlaywrightPage reports whether name is `page` or `frame`, also with a
// number or a letter behind it as in `page2` and `pageB`. With suffix, a name
// that ends in `Page` or `Frame` counts too.
func namesPlaywrightPage(name string, suffix bool) bool {
  if suffix && (strings.HasSuffix(name, "Page") || strings.HasSuffix(name, "Frame")) {
    return true
  }
  rest, ok := strings.CutPrefix(name, "page")
  if !ok {
    rest, ok = strings.CutPrefix(name, "frame")
  }
  return ok && (strings.Trim(rest, "0123456789") == "" || len(rest) == 1 && 'A' <= rest[0] && rest[0] <= 'Z')
}

// isNoPlaywrightPage reports whether node, or the constant it reads, is made as a
// locator or an object of the project: `const nextPage = page.getByText("a")`,
// `const loginPage = new LoginPage(page)`.
func isNoPlaywrightPage(ctx *Context, node *shimast.Node) bool {
  if node.Kind == shimast.KindIdentifier {
    node = unwrapReferenceExpression(constantInitializer(ctx, node))
  }
  if node == nil || node.Kind != shimast.KindCallExpression {
    return node != nil && node.Kind == shimast.KindNewExpression
  }
  chain := callChain(node)
  if len(chain) < 2 {
    return false
  }
  switch method := chain[len(chain)-1]; method {
  case "locator", "frameLocator", "first", "last", "nth", "filter", "and", "or":
    return true
  default:
    return strings.HasPrefix(method, "getBy")
  }
}

func callArgument(call *shimast.CallExpression, index int) *shimast.Node {
  if call == nil || call.Arguments == nil || index < 0 || index >= len(call.Arguments.Nodes) {
    return nil
  }
  return stripParens(call.Arguments.Nodes[index])
}

func isPlaywrightTrueLiteral(node *shimast.Node) bool {
  return node != nil && node.Kind == shimast.KindTrueKeyword
}

func isStringLiteralValue(node *shimast.Node, value string) bool {
  return stringLiteralText(stripParens(node)) == value
}

// enclosingPlaywrightCall returns the nearest call of Playwright around node
// whose chain matches, or nil.
func enclosingPlaywrightCall(ctx *Context, node *shimast.Node, match func([]string) bool) *shimast.Node {
  for cur := node.Parent; cur != nil; cur = cur.Parent {
    if cur.Kind == shimast.KindCallExpression && match(testChainOf(ctx, playwrightTool, cur)) {
      return cur
    }
  }
  return nil
}

func playwrightCallbackArg(call *shimast.CallExpression) *shimast.Node {
  if call == nil || call.Arguments == nil {
    return nil
  }
  for _, arg := range call.Arguments.Nodes {
    arg = stripParens(arg)
    if arg != nil && isFunctionLikeKind(arg) {
      return arg
    }
  }
  return nil
}

func runPlaywrightFocusedTest(ctx *Context, root *shimast.Node) {
  forEachTestCall(ctx, playwrightTool, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if len(chain) > 1 && chain[len(chain)-1] == "only" && (isPlaywrightTestCall(chain) || isPlaywrightDescribeCall(chain)) {
      ctx.Report(node, "Unexpected focused Playwright test.")
    }
  })
}

func runPlaywrightSkippedTest(ctx *Context, root *shimast.Node) {
  forEachTestCall(ctx, playwrightTool, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if len(chain) > 1 && chain[len(chain)-1] == "skip" &&
      (isPlaywrightTestCall(chain) || isPlaywrightDescribeCall(chain) || playwrightChainText(chain) == "test.step.skip") {
      ctx.Report(node, "Unexpected skipped Playwright test.")
    }
  })
}

func runPlaywrightNoPagePause(ctx *Context, root *shimast.Node) {
  reportMatchingCall(ctx, root, func(chain []string, call *shimast.CallExpression) bool {
    return playwrightPageMethod(ctx, call, chain) == "pause"
  }, "Unexpected page.pause().")
}

func runPlaywrightNoWaitForTimeout(ctx *Context, root *shimast.Node) {
  reportMatchingCall(ctx, root, func(chain []string, call *shimast.CallExpression) bool {
    return playwrightPageMethod(ctx, call, chain) == "waitForTimeout"
  }, "Unexpected page.waitForTimeout().")
}

func runPlaywrightNoWaitForNavigation(ctx *Context, root *shimast.Node) {
  reportMatchingCall(ctx, root, func(chain []string, call *shimast.CallExpression) bool {
    return playwrightPageMethod(ctx, call, chain) == "waitForNavigation"
  }, "Unexpected page.waitForNavigation().")
}

func runPlaywrightNoWaitForSelector(ctx *Context, root *shimast.Node) {
  reportMatchingCall(ctx, root, func(chain []string, call *shimast.CallExpression) bool {
    return playwrightPageMethod(ctx, call, chain) == "waitForSelector"
  }, "Unexpected page.waitForSelector(). Use locators instead.")
}

func runPlaywrightNoEval(ctx *Context, root *shimast.Node) {
  reportMatchingCall(ctx, root, func(chain []string, call *shimast.CallExpression) bool {
    method := playwrightPageMethod(ctx, call, chain)
    return method == "$eval" || method == "$$eval"
  }, "Unexpected page eval helper.")
}

func runPlaywrightNoElementHandle(ctx *Context, root *shimast.Node) {
  reportMatchingCall(ctx, root, func(chain []string, call *shimast.CallExpression) bool {
    if len(chain) < 2 || callsOwnMethod(chain) {
      return false
    }
    switch playwrightPageMethod(ctx, call, chain) {
    case "$", "$$":
      return true
    }
    last := chain[len(chain)-1]
    return last == "elementHandle" || last == "elementHandles"
  }, "Unexpected ElementHandle usage. Prefer locators.")
}

func runPlaywrightNoGetByTitle(ctx *Context, root *shimast.Node) {
  reportMatchingCall(ctx, root, func(chain []string, _ *shimast.CallExpression) bool {
    return len(chain) > 0 && chain[len(chain)-1] == "getByTitle" && !callsOwnMethod(chain)
  }, "Unexpected getByTitle().")
}

func runPlaywrightNoNthMethods(ctx *Context, root *shimast.Node) {
  reportMatchingCall(ctx, root, func(chain []string, _ *shimast.CallExpression) bool {
    if len(chain) == 0 || callsOwnMethod(chain) {
      return false
    }
    switch chain[len(chain)-1] {
    case "first", "last", "nth":
      return true
    }
    return false
  }, "Unexpected positional locator method.")
}

func runPlaywrightNoHooks(ctx *Context, root *shimast.Node) {
  reportMatchingTestCall(ctx, func(chain []string, _ *shimast.CallExpression) bool {
    return isPlaywrightHookCall(chain)
  }, "Unexpected Playwright hook.")
}

func runPlaywrightNoSlowedTest(ctx *Context, root *shimast.Node) {
  reportMatchingTestCall(ctx, func(chain []string, _ *shimast.CallExpression) bool {
    return len(chain) > 1 && chain[0] == "test" && chain[len(chain)-1] == "slow"
  }, "Unexpected slowed Playwright test.")
}

func runPlaywrightNoForceOption(ctx *Context, root *shimast.Node) {
  forEachFileCall(ctx, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if !isPlaywrightForceOptionMethod(chain) {
      return
    }
    lastArg := -1
    if call.Arguments != nil {
      lastArg = len(call.Arguments.Nodes) - 1
    }
    options := callArgument(call, lastArg)
    if isPlaywrightTrueLiteral(objectPropertyValue(options, "force")) {
      ctx.Report(objectProperty(options, "force"), "Unexpected Playwright force option.")
    }
  })
}

func isPlaywrightForceOptionMethod(chain []string) bool {
  if len(chain) < 2 || callsOwnMethod(chain) {
    return false
  }
  switch chain[len(chain)-1] {
  case "check", "clear", "click", "dblclick", "dragAndDrop", "dragTo", "fill", "hover", "selectOption", "selectText", "setChecked", "tap", "uncheck":
    return true
  }
  return false
}

func runPlaywrightNoNetworkidle(ctx *Context, root *shimast.Node) {
  forEachFileCall(ctx, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if !isPlaywrightNetworkidleMethod(chain) {
      return
    }
    method := chain[len(chain)-1]
    if method == "waitForLoadState" && isStringLiteralValue(callArgument(call, 0), "networkidle") {
      ctx.Report(callArgument(call, 0), "Unexpected networkidle load state.")
      return
    }
    options := playwrightWaitUntilOptionsArgument(call, method)
    value := objectPropertyValue(options, "waitUntil")
    if isStringLiteralValue(value, "networkidle") {
      ctx.Report(value, "Unexpected networkidle waitUntil option.")
    }
  })
}

func isPlaywrightNetworkidleMethod(chain []string) bool {
  if len(chain) < 2 || callsOwnMethod(chain) {
    return false
  }
  switch chain[len(chain)-1] {
  case "goBack", "goForward", "goto", "reload", "setContent", "waitForLoadState", "waitForNavigation", "waitForURL":
    return true
  }
  return false
}

func playwrightWaitUntilOptionsArgument(call *shimast.CallExpression, method string) *shimast.Node {
  switch method {
  case "goBack", "goForward", "reload", "waitForNavigation":
    return callArgument(call, 0)
  case "goto", "setContent", "waitForURL":
    return callArgument(call, 1)
  }
  return nil
}

func runPlaywrightExpectExpect(ctx *Context, root *shimast.Node) {
  forEachTestCall(ctx, playwrightTool, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if !declaresPlaywrightTest(call, chain) {
      return
    }
    callback := playwrightCallbackArg(call)
    if callback == nil {
      return
    }
    body := callback.Body()
    if body == nil {
      return
    }
    if !bodyAsserts(ctx, playwrightTool, body, "expect") {
      ctx.Report(node, "Playwright test has no assertion.")
    }
  })
}

func runPlaywrightNoConditionalExpect(ctx *Context, root *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    if isExpectCallNode(ctx, node) && enclosingTestBlock(ctx, node, playwrightBlockOf) == testBlockTest && runsConditionally(ctx, node, playwrightBlockOf) {
      ctx.Report(node, "Avoid conditional Playwright expect calls.")
    }
  })
}

func runPlaywrightNoConditionalInTest(ctx *Context, root *shimast.Node) {
  forEachFileNodeOf(ctx, []shimast.Kind{
    shimast.KindIfStatement,
    shimast.KindConditionalExpression,
    shimast.KindSwitchStatement,
  }, func(node *shimast.Node) {
    if enclosingTestBlock(ctx, node, playwrightBlockOf) == testBlockTest {
      ctx.Report(node, "Avoid conditional logic in Playwright tests.")
    }
  })
}

func runPlaywrightNoDuplicateHooks(ctx *Context, root *shimast.Node) {
  type hook struct {
    suite *shimast.Node
    name  string
  }
  seen := map[hook]bool{}
  forEachTestCall(ctx, playwrightTool, func(node *shimast.Node, _ *shimast.CallExpression, chain []string) {
    if !isPlaywrightHookCall(chain) {
      return
    }
    key := hook{suite: enclosingPlaywrightCall(ctx, node, isPlaywrightDescribeCall), name: chain[len(chain)-1]}
    if seen[key] {
      ctx.Report(node, "Duplicate Playwright "+key.name+" hook.")
    }
    seen[key] = true
  })
}

func runPlaywrightNoDuplicateSlow(ctx *Context, root *shimast.Node) {
  forEachTestCall(ctx, playwrightTool, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if !declaresPlaywrightTest(call, chain) {
      return
    }
    callback := playwrightCallbackArg(call)
    if callback == nil || callback.Body() == nil {
      return
    }
    count := 0
    walkDescendants(callback.Body(), func(child *shimast.Node) {
      if chain := testChainOf(ctx, playwrightTool, child); len(chain) > 1 && chain[0] == "test" && chain[len(chain)-1] == "slow" {
        count++
        if count > 1 {
          ctx.Report(child, "Duplicate test.slow() call.")
        }
      }
    })
  })
}

func runPlaywrightNoNestedStep(ctx *Context, root *shimast.Node) {
  isStep := func(chain []string) bool { return playwrightChainText(chain) == "test.step" }
  forEachTestCall(ctx, playwrightTool, func(node *shimast.Node, _ *shimast.CallExpression, chain []string) {
    if isStep(chain) && enclosingPlaywrightCall(ctx, node, isStep) != nil {
      ctx.Report(node, "Unexpected nested test.step().")
    }
  })
}

func runPlaywrightNoStandaloneExpect(ctx *Context, root *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    if isExpectCallNode(ctx, node) && runsWithoutTest(ctx, node, playwrightBlockOf) {
      ctx.Report(node, "Unexpected Playwright expect outside a test block.")
    }
  })
}

func runPlaywrightPreferLocator(ctx *Context, root *shimast.Node) {
  methods := map[string]bool{
    "check": true, "click": true, "dblclick": true, "dispatchEvent": true, "fill": true,
    "focus": true, "getAttribute": true, "hover": true, "innerHTML": true, "innerText": true,
    "inputValue": true, "isChecked": true, "isDisabled": true, "isEditable": true,
    "isEnabled": true, "isHidden": true, "isVisible": true, "press": true,
    "selectOption": true, "setChecked": true, "setInputFiles": true, "tap": true,
    "textContent": true, "uncheck": true,
  }
  reportMatchingCall(ctx, root, func(chain []string, call *shimast.CallExpression) bool {
    return methods[playwrightPageMethod(ctx, call, chain)]
  }, "Prefer locator-based Playwright APIs.")
}

func runPlaywrightPreferWebFirstAssertions(ctx *Context, root *shimast.Node) {
  forEachTestCall(ctx, playwrightTool, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    switch chain[len(chain)-1] {
    case "toBe", "toEqual", "toBeTruthy", "toBeFalsy":
    default:
      return
    }
    method, _, awaited := playwrightAssertedMethod(ctx, call)
    switch method {
    case "isVisible", "isHidden", "isEnabled", "isDisabled", "isEditable", "isChecked":
      // Without `await` the assertion compares a promise, so it is wrong too.
    case "allInnerTexts", "allTextContents", "getAttribute", "innerText", "inputValue", "textContent":
      if !awaited {
        // Elements of the DOM have members of these names.
        return
      }
    default:
      return
    }
    ctx.Report(node, "Prefer Playwright web-first assertions.")
  })
}

// playwrightAssertedMethod reads the value of an assertion that is the result of
// a method, as `expect(await locator.count()).toBe(1)`: the name of the method,
// its call and whether the assertion awaits it.
func playwrightAssertedMethod(ctx *Context, matcher *shimast.CallExpression) (string, *shimast.CallExpression, bool) {
  expectCall := matchedExpectCall(ctx, matcher.Expression, isExpectCallNode)
  if expectCall == nil {
    return "", nil, false
  }
  value := unwrapReferenceExpression(callArgument(expectCall, 0))
  awaited := value != nil && value.Kind == shimast.KindAwaitExpression
  if awaited {
    value = unwrapReferenceExpression(value.Expression())
  }
  if value == nil || value.Kind != shimast.KindCallExpression {
    return "", nil, false
  }
  call := value.AsCallExpression()
  _, name, member := callChainStep(unwrapReferenceExpression(call.Expression))
  if !member {
    return "", nil, false
  }
  return name, call, awaited
}

func runPlaywrightPreferToHaveCount(ctx *Context, root *shimast.Node) {
  reportMatchingTestCall(ctx, func(chain []string, call *shimast.CallExpression) bool {
    expected := ""
    switch chain[len(chain)-1] {
    case "toBe", "toEqual", "toStrictEqual":
      expected = "count"
    case "toHaveLength":
      expected = "all"
    default:
      return false
    }
    method, asserted, awaited := playwrightAssertedMethod(ctx, call)
    // `Promise.all` takes an argument, `locator.all` none.
    return awaited && method == expected && callArgument(asserted, 0) == nil
  }, "Prefer toHaveCount().")
}

func runPlaywrightPreferToHaveLength(ctx *Context, root *shimast.Node) {
  reportMatchingTestCall(ctx, func(chain []string, call *shimast.CallExpression) bool {
    switch chain[len(chain)-1] {
    case "toBe", "toEqual", "toStrictEqual":
      expectCall := matchedExpectCall(ctx, call.Expression, isExpectCallNode)
      return expectCall != nil && readsLength(callArgument(expectCall, 0))
    }
    return false
  }, "Prefer toHaveLength().")
}

func runPlaywrightValidExpect(ctx *Context, root *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    if !isExpectCallNode(ctx, node) {
      return
    }
    argc := 0
    if arguments := node.AsCallExpression().Arguments; arguments != nil {
      argc = len(arguments.Nodes)
    }
    if argc < 1 || argc > 2 {
      ctx.Report(node, "Expect takes a value and an optional message.")
    }
  })
}

func runPlaywrightValidDescribeCallback(ctx *Context, root *shimast.Node) {
  forEachTestCall(ctx, playwrightTool, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if !isPlaywrightDescribeCall(chain) {
      return
    }
    callback := playwrightCallbackArg(call)
    if callback == nil {
      ctx.Report(node, "Playwright describe must have a callback.")
      return
    }
    reportDescribeCallback(ctx, callback, false, "Playwright")
  })
}

func runPlaywrightValidTitle(ctx *Context, root *shimast.Node) {
  forEachTestCall(ctx, playwrightTool, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    title := callArgument(call, 0)
    if title == nil {
      return
    }
    block := "test"
    switch {
    case declaresPlaywrightTest(call, chain):
    case isPlaywrightDescribeCall(chain):
      if isFunctionLikeKind(title) {
        // A suite may have no title.
        return
      }
      block = "describe"
    case len(chain) > 1 && chain[0] == "test" && chain[1] == "step":
      block = "step"
    default:
      return
    }
    if title.Kind == shimast.KindIdentifier {
      if title = stripParens(constantInitializer(ctx, title)); title == nil {
        return
      }
    }
    switch title.Kind {
    case shimast.KindIdentifier, shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
      // The source does not tell what the name holds.
      return
    }
    // A step may take its title from any expression.
    if block != "step" || isPlainText(title) {
      reportTestTitle(ctx, node, title, "Playwright", block)
    }
  })
}

func runPlaywrightRequireToThrowMessage(ctx *Context, root *shimast.Node) {
  reportMatchingTestCall(ctx, func(chain []string, call *shimast.CallExpression) bool {
    if expectsNoThrow(chain) {
      return false
    }
    switch chain[len(chain)-1] {
    case "toThrow", "toThrowError":
      return (call.Arguments == nil || len(call.Arguments.Nodes) == 0) &&
        matchedExpectCall(ctx, call.Expression, isExpectCallNode) != nil
    }
    return false
  }, "Add an expected message to toThrow().")
}

func runPlaywrightRequireToPassTimeout(ctx *Context, root *shimast.Node) {
  reportMatchingTestCall(ctx, func(chain []string, call *shimast.CallExpression) bool {
    if chain[len(chain)-1] != "toPass" || matchedExpectCall(ctx, call.Expression, isExpectCallNode) == nil {
      return false
    }
    options := unwrapReferenceExpression(callArgument(call, 0))
    if options == nil {
      return true
    }
    // An option from elsewhere may be a timeout that this call does not spell.
    if options.Kind != shimast.KindObjectLiteralExpression ||
      slices.ContainsFunc(options.Properties(), func(property *shimast.Node) bool { return property.Kind == shimast.KindSpreadAssignment }) {
      return false
    }
    return objectProperty(options, "timeout") == nil
  }, "Add a timeout option to toPass().")
}

// reportMatchingTestCall is reportMatchingCall for the calls that start at the
// `test` or `expect` of Playwright.
func reportMatchingTestCall(ctx *Context, match func([]string, *shimast.CallExpression) bool, message string) {
  forEachTestCall(ctx, playwrightTool, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if match(chain, call) {
      ctx.Report(node, message)
    }
  })
}

func reportMatchingCall(ctx *Context, root *shimast.Node, match func([]string, *shimast.CallExpression) bool, message string) {
  forEachFileCall(ctx, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if match(chain, call) {
      ctx.Report(node, message)
    }
  })
}

func runPlaywrightMaxExpects(ctx *Context, root *shimast.Node) {
  forEachTestCall(ctx, playwrightTool, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if !declaresPlaywrightTest(call, chain) {
      return
    }
    callback := playwrightCallbackArg(call)
    if callback == nil || callback.Body() == nil {
      return
    }
    count := 0
    walkDescendants(callback.Body(), func(child *shimast.Node) {
      if isExpectCallNode(ctx, child) {
        count++
      }
    })
    if count > 5 {
      ctx.Report(node, fmt.Sprintf("Playwright test has too many assertions (%d > 5).", count))
    }
  })
}

func init() {
  Register(playwrightRule{name: "expect-expect", run: runPlaywrightExpectExpect})
  Register(playwrightRule{name: "max-expects", run: runPlaywrightMaxExpects})
  Register(playwrightRule{name: "no-conditional-expect", run: runPlaywrightNoConditionalExpect})
  Register(playwrightRule{name: "no-conditional-in-test", run: runPlaywrightNoConditionalInTest})
  Register(playwrightRule{name: "no-duplicate-hooks", run: runPlaywrightNoDuplicateHooks})
  Register(playwrightRule{name: "no-duplicate-slow", run: runPlaywrightNoDuplicateSlow})
  Register(playwrightRule{name: "no-element-handle", run: runPlaywrightNoElementHandle})
  Register(playwrightRule{name: "no-eval", run: runPlaywrightNoEval})
  Register(playwrightRule{name: "no-focused-test", run: runPlaywrightFocusedTest})
  Register(playwrightRule{name: "no-force-option", run: runPlaywrightNoForceOption})
  Register(playwrightRule{name: "no-get-by-title", run: runPlaywrightNoGetByTitle})
  Register(playwrightRule{name: "no-hooks", run: runPlaywrightNoHooks})
  Register(playwrightRule{name: "no-nested-step", run: runPlaywrightNoNestedStep})
  Register(playwrightRule{name: "no-networkidle", run: runPlaywrightNoNetworkidle})
  Register(playwrightRule{name: "no-nth-methods", run: runPlaywrightNoNthMethods})
  Register(playwrightRule{name: "no-page-pause", run: runPlaywrightNoPagePause})
  Register(playwrightRule{name: "no-skipped-test", run: runPlaywrightSkippedTest})
  Register(playwrightRule{name: "no-slowed-test", run: runPlaywrightNoSlowedTest})
  Register(playwrightRule{name: "no-standalone-expect", run: runPlaywrightNoStandaloneExpect})
  Register(playwrightRule{name: "no-wait-for-navigation", run: runPlaywrightNoWaitForNavigation})
  Register(playwrightRule{name: "no-wait-for-selector", run: runPlaywrightNoWaitForSelector})
  Register(playwrightRule{name: "no-wait-for-timeout", run: runPlaywrightNoWaitForTimeout})
  Register(playwrightRule{name: "prefer-locator", run: runPlaywrightPreferLocator})
  Register(playwrightRule{name: "prefer-to-have-count", run: runPlaywrightPreferToHaveCount})
  Register(playwrightRule{name: "prefer-to-have-length", run: runPlaywrightPreferToHaveLength})
  Register(playwrightRule{name: "prefer-web-first-assertions", run: runPlaywrightPreferWebFirstAssertions})
  Register(playwrightRule{name: "require-to-pass-timeout", run: runPlaywrightRequireToPassTimeout})
  Register(playwrightRule{name: "require-to-throw-message", run: runPlaywrightRequireToThrowMessage})
  Register(playwrightRule{name: "valid-describe-callback", run: runPlaywrightValidDescribeCallback})
  Register(playwrightRule{name: "valid-expect", run: runPlaywrightValidExpect})
  Register(playwrightRule{name: "valid-title", run: runPlaywrightValidTitle})
}
