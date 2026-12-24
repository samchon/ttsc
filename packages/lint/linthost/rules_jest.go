package linthost

import (
  "fmt"
  "regexp"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type jestRule struct {
  name string
  run  func(*Context, *shimast.Node)
}

func (r jestRule) Name() string           { return "jest/" + r.name }
func (r jestRule) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (r jestRule) Check(ctx *Context, node *shimast.Node) {
  if r.run != nil {
    r.run(ctx, node)
  }
}

func isJestTestCall(chain []string) bool {
  if len(chain) == 0 || callChainHasUnknown(chain) {
    return false
  }
  switch chain[0] {
  case "test", "it", "fit", "xit", "xtest":
    return true
  }
  return false
}

func isJestDescribeCall(chain []string) bool {
  if len(chain) == 0 || callChainHasUnknown(chain) {
    return false
  }
  switch chain[0] {
  case "describe", "fdescribe", "xdescribe":
    return true
  }
  return false
}

func isJestHookName(name string) bool {
  switch name {
  case "beforeAll", "beforeEach", "afterAll", "afterEach":
    return true
  }
  return false
}

func isJestHookCall(chain []string) bool {
  return len(chain) == 1 && isJestHookName(chain[0])
}

func isJestTestLikeCall(chain []string) bool {
  return isJestTestCall(chain) || isJestDescribeCall(chain)
}

// jestBlockOf names the block a call of Jest opens.
func jestBlockOf(call *shimast.CallExpression) testBlock {
  chain := callChain(call.Expression)
  switch {
  case isJestTestCall(chain):
    return testBlockTest
  case isJestDescribeCall(chain):
    return testBlockDescribe
  case isJestHookCall(chain):
    return testBlockHook
  }
  return testBlockNone
}

func isJestExpectCallNode(node *shimast.Node) bool {
  return node != nil && node.Kind == shimast.KindCallExpression &&
    identifierText(stripParens(node.AsCallExpression().Expression)) == "expect"
}

func jestCallArgument(call *shimast.CallExpression, index int) *shimast.Node {
  if call == nil || call.Arguments == nil || index < 0 || index >= len(call.Arguments.Nodes) {
    return nil
  }
  return stripParens(call.Arguments.Nodes[index])
}

func jestCallbackArg(call *shimast.CallExpression) *shimast.Node {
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

// jestTitleText returns the title of a test or suite, or "" when the source does
// not tell it.
func jestTitleText(call *shimast.CallExpression) string {
  return stringLiteralText(jestCallArgument(call, 0))
}

func walkJestBody(root *shimast.Node, visit func(*shimast.Node)) {
  if root == nil {
    return
  }
  var walk func(*shimast.Node)
  walk = func(node *shimast.Node) {
    if node == nil {
      return
    }
    if node != root && isFunctionLikeKind(node) {
      return
    }
    visit(node)
    node.ForEachChild(func(child *shimast.Node) bool {
      walk(child)
      return false
    })
  }
  walk(root)
}

// forEachJestCall visits the calls whose chain matches. `test.each(table)` only
// makes the function that declares the tests, so it counts for nothing until
// that function is called.
func forEachJestCall(ctx *Context, match func([]string) bool, visit func(*shimast.Node, *shimast.CallExpression, []string)) {
  forEachFileCall(ctx, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if !match(chain) {
      return
    }
    _, name, member := callChainStep(unwrapReferenceExpression(call.Expression))
    if takesTable := member && name == "each"; !takesTable {
      visit(node, call, chain)
    }
  })
}

// jestChainHas reports whether a modifier follows the first name of the chain.
func jestChainHas(chain []string, modifier string) bool {
  for _, name := range chain[1:] {
    if name == modifier {
      return true
    }
  }
  return false
}

func nearestJestDescribeAncestor(node *shimast.Node) *shimast.Node {
  for cur := node.Parent; cur != nil; cur = cur.Parent {
    if cur.Kind != shimast.KindCallExpression {
      continue
    }
    call := cur.AsCallExpression()
    if call != nil && isJestDescribeCall(callChain(call.Expression)) {
      return cur
    }
  }
  return nil
}

func jestSuiteKey(node *shimast.Node) string {
  if node == nil {
    return "root"
  }
  return fmt.Sprintf("%d:%d", node.Pos(), node.End())
}

func jestParameterName(param *shimast.Node) string {
  if param == nil || param.Kind != shimast.KindParameter {
    return ""
  }
  decl := param.AsParameterDeclaration()
  if decl == nil {
    return ""
  }
  return identifierText(decl.Name())
}

func isJestLengthAccess(node *shimast.Node) bool {
  node = stripParens(node)
  if node == nil || node.Kind != shimast.KindPropertyAccessExpression {
    return false
  }
  access := node.AsPropertyAccessExpression()
  return access != nil && identifierText(access.Name()) == "length"
}

func runJestFocusedTests(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, func(chain []string) bool {
    return isJestTestLikeCall(chain) && (chain[0] == "fit" || chain[0] == "fdescribe" || jestChainHas(chain, "only"))
  }, func(node *shimast.Node, _ *shimast.CallExpression, _ []string) {
    ctx.Report(node, "Unexpected focused Jest test.")
  })
}

func runJestDisabledTests(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, func(chain []string) bool {
    return isJestTestLikeCall(chain) && (chain[0] == "xit" || chain[0] == "xtest" || chain[0] == "xdescribe" || jestChainHas(chain, "skip"))
  }, func(node *shimast.Node, _ *shimast.CallExpression, _ []string) {
    ctx.Report(node, "Unexpected disabled Jest test.")
  })
}

func runJestNoTestPrefixes(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, func(chain []string) bool {
    return len(chain) > 0 && (chain[0] == "fit" || chain[0] == "fdescribe" || chain[0] == "xit" || chain[0] == "xtest" || chain[0] == "xdescribe")
  }, func(node *shimast.Node, _ *shimast.CallExpression, _ []string) {
    ctx.Report(node, "Unexpected Jest test prefix alias.")
  })
}

func runJestExpectExpect(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, isJestTestCall, func(node *shimast.Node, call *shimast.CallExpression, _ []string) {
    callback := jestCallbackArg(call)
    if callback == nil {
      return
    }
    body := callback.Body()
    if body == nil {
      return
    }
    if !containsCall(body, func(call *shimast.CallExpression) bool {
      chain := callChain(call.Expression)
      return len(chain) > 0 && chain[0] == "expect"
    }) {
      ctx.Report(node, "Jest test has no assertion.")
    }
  })
}

func runJestNoConditionalExpect(ctx *Context, root *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    if isJestExpectCallNode(node) && enclosingTestBlock(node, jestBlockOf) == testBlockTest && runsConditionally(node, jestBlockOf) {
      ctx.Report(node, "Avoid conditional Jest expect calls.")
    }
  })
}

func runJestNoConditionalInTest(ctx *Context, root *shimast.Node) {
  forEachFileNodeOf(ctx, []shimast.Kind{
    shimast.KindIfStatement,
    shimast.KindConditionalExpression,
    shimast.KindSwitchStatement,
  }, func(node *shimast.Node) {
    if enclosingTestBlock(node, jestBlockOf) == testBlockTest {
      ctx.Report(node, "Avoid conditional logic in Jest tests.")
    }
  })
}

func runJestNoStandaloneExpect(ctx *Context, root *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    if isJestExpectCallNode(node) && runsWithoutTest(node, jestBlockOf) {
      ctx.Report(node, "Unexpected Jest expect outside a test block.")
    }
  })
}

func runJestNoDoneCallback(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, func(chain []string) bool {
    return isJestTestCall(chain) || isJestHookCall(chain)
  }, func(_ *shimast.Node, call *shimast.CallExpression, chain []string) {
    // Jest counts the parameters, whatever their names are. A row of a table
    // comes before the callback.
    argument, row := 1, 0
    if isJestHookCall(chain) {
      argument = 0
    } else if jestChainHas(chain, "each") {
      // A template gives its row as one object. An array gives each column a
      // parameter, so the source does not tell the callback of Jest from one.
      if stripParens(call.Expression).Kind != shimast.KindTaggedTemplateExpression {
        return
      }
      row = 1
    }
    callback := jestCallArgument(call, argument)
    if callback == nil || !isFunctionLikeKind(callback) {
      return
    }
    parameters := callback.Parameters()
    // `this` only types the function.
    if len(parameters) != 0 && jestParameterName(parameters[0]) == "this" {
      parameters = parameters[1:]
    }
    if len(parameters) == row+1 {
      ctx.Report(parameters[row], "Avoid Jest done callbacks. Return a promise or use async/await.")
    }
  })
}

// isCommonJSExport reports whether an assignment sets `module.exports` or a
// member of the exports. A variable of the file can have either name.
func isCommonJSExport(ctx *Context, assignment *shimast.BinaryExpression) bool {
  if assignment.OperatorToken == nil || assignment.OperatorToken.Kind != shimast.KindEqualsToken {
    return false
  }
  target := stripParens(assignment.Left)
  for target != nil && target.Kind == shimast.KindPropertyAccessExpression {
    object := stripParens(target.Expression())
    if identifierText(object) == "exports" ||
      identifierText(object) == "module" && identifierText(target.Name()) == "exports" {
      return lexicalScopesOf(ctx, object).bindingOf(object) == nil
    }
    target = object
  }
  return false
}

func runJestNoExport(ctx *Context, root *shimast.Node) {
  declaresTest := false
  forEachJestCall(ctx, isJestTestCall, func(*shimast.Node, *shimast.CallExpression, []string) {
    declaresTest = true
  })
  if !declaresTest {
    // A module without a test is a helper that tests import.
    return
  }
  forEachFileNodeOf(ctx, []shimast.Kind{
    shimast.KindBinaryExpression,
    shimast.KindExportDeclaration,
    shimast.KindExportAssignment,
    shimast.KindVariableStatement,
    shimast.KindFunctionDeclaration,
    shimast.KindClassDeclaration,
    shimast.KindInterfaceDeclaration,
    shimast.KindTypeAliasDeclaration,
    shimast.KindEnumDeclaration,
  }, func(node *shimast.Node) {
    switch node.Kind {
    case shimast.KindBinaryExpression:
      if isCommonJSExport(ctx, node.AsBinaryExpression()) {
        ctx.Report(node, "Unexpected export from Jest test file.")
      }
    case shimast.KindExportDeclaration, shimast.KindExportAssignment:
      ctx.Report(node, "Unexpected export from Jest test file.")
    default:
      if hasModifier(node, shimast.KindExportKeyword) {
        ctx.Report(node, "Unexpected export from Jest test file.")
      }
    }
  })
}

func runJestNoIdenticalTitle(ctx *Context, root *shimast.Node) {
  seen := map[string]*shimast.Node{}
  forEachJestCall(ctx, isJestTestLikeCall, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    title := jestTitleText(call)
    if title == "" || jestChainHas(chain, "each") {
      // The row of a table completes the title.
      return
    }
    group := "test"
    if isJestDescribeCall(chain) {
      group = "describe"
    }
    parentSuite := nearestJestDescribeAncestor(node)
    key := jestSuiteKey(parentSuite) + ":" + group + ":" + title
    if seen[key] != nil {
      ctx.Report(node, "Duplicate Jest "+group+" title "+fmt.Sprintf("%q", title)+".")
      return
    }
    seen[key] = node
  })
}

func runJestValidExpect(ctx *Context, root *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    if !isJestExpectCallNode(node) {
      return
    }
    call := node.AsCallExpression()
    argc := 0
    if call != nil && call.Arguments != nil {
      argc = len(call.Arguments.Nodes)
    }
    if argc != 1 {
      ctx.Report(node, "Expect must have exactly one argument.")
      return
    }
    use := expectUseOf(node)
    switch {
    case use.matcher == "":
      ctx.Report(use.last, "Expect must call a matcher.")
    case use.call == nil:
      ctx.Report(use.last, "Expect matcher must be called.")
    case (use.promised || use.matcher == "toResolve" || use.matcher == "toReject") && !isAssertionHandled(ctx, use.call):
      ctx.Report(use.call, "Await or return the promise of this Jest assertion.")
    }
  })
}

func runJestPreferToHaveLength(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, func(chain []string) bool {
    if len(chain) == 0 {
      return false
    }
    switch chain[len(chain)-1] {
    case "toBe", "toEqual", "toStrictEqual":
      return true
    }
    return false
  }, func(node *shimast.Node, call *shimast.CallExpression, _ []string) {
    expectCall := matchedExpectCall(call.Expression, isJestExpectCallNode)
    if expectCall == nil || !isJestLengthAccess(jestCallArgument(expectCall, 0)) {
      return
    }
    ctx.Report(node, "Prefer toHaveLength() for length assertions.")
  })
}

func runJestValidDescribeCallback(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, isJestDescribeCall, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    callback := jestCallbackArg(call)
    if callback == nil {
      ctx.Report(node, "Jest describe must have a callback.")
      return
    }
    reportDescribeCallback(ctx, callback, jestChainHas(chain, "each"), "Jest")
  })
}

func runJestValidTitle(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, isJestTestLikeCall, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    title := jestCallArgument(call, 0)
    if title == nil {
      return
    }
    reportTestTitle(ctx, node, title, "Jest", chain[0])
    // Only the rows of an array fill in specifiers. A tagged table has names.
    if jestChainHas(chain, "each") && stripParens(call.Expression).Kind == shimast.KindCallExpression {
      text := strings.ReplaceAll(stringLiteralText(title), "%%", "")
      if specifier := jestUnknownSpecifier.FindString(text); specifier != "" {
        ctx.Report(title, "Jest knows no format specifier `"+specifier+"`.")
      }
    }
  })
}

// jestUnknownSpecifier matches a format specifier that the title of
// `test.each(rows)` does not support.
var jestUnknownSpecifier = regexp.MustCompile(`%[^psdifjo#$%]`)

func runJestNoDuplicateHooks(ctx *Context, root *shimast.Node) {
  seen := map[string]*shimast.Node{}
  forEachJestCall(ctx, isJestHookCall, func(node *shimast.Node, _ *shimast.CallExpression, chain []string) {
    parentSuite := nearestJestDescribeAncestor(node)
    key := jestSuiteKey(parentSuite) + ":" + chain[0]
    if seen[key] != nil {
      ctx.Report(node, "Duplicate Jest "+chain[0]+" hook.")
      return
    }
    seen[key] = node
  })
}

func runJestNoHooks(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, isJestHookCall, func(node *shimast.Node, _ *shimast.CallExpression, _ []string) {
    ctx.Report(node, "Unexpected Jest hook.")
  })
}

func runJestNoTestReturnStatement(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, isJestTestCall, func(_ *shimast.Node, call *shimast.CallExpression, _ []string) {
    callback := jestCallbackArg(call)
    if callback == nil || callback.Body() == nil {
      return
    }
    walkJestBody(callback.Body(), func(child *shimast.Node) {
      if child.Kind == shimast.KindReturnStatement && child.AsReturnStatement().Expression != nil {
        ctx.Report(child, "Unexpected return statement in Jest test.")
      }
    })
  })
}

func runJestRequireToThrowMessage(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, func(chain []string) bool {
    if len(chain) == 0 {
      return false
    }
    last := chain[len(chain)-1]
    return (last == "toThrow" || last == "toThrowError") && !expectsNoThrow(chain)
  }, func(node *shimast.Node, call *shimast.CallExpression, _ []string) {
    if matchedExpectCall(call.Expression, isJestExpectCallNode) == nil {
      return
    }
    if call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
      ctx.Report(node, "Add an expected message to toThrow().")
    }
  })
}

func runJestMaxExpects(ctx *Context, root *shimast.Node) {
  forEachJestCall(ctx, isJestTestCall, func(node *shimast.Node, call *shimast.CallExpression, _ []string) {
    callback := jestCallbackArg(call)
    if callback == nil || callback.Body() == nil {
      return
    }
    count := 0
    walkDescendants(callback.Body(), func(child *shimast.Node) {
      if isJestExpectCallNode(child) {
        count++
      }
    })
    if count > 5 {
      ctx.Report(node, fmt.Sprintf("Jest test has too many assertions (%d > 5).", count))
    }
  })
}

func init() {
  Register(jestRule{name: "expect-expect", run: runJestExpectExpect})
  Register(jestRule{name: "max-expects", run: runJestMaxExpects})
  Register(jestRule{name: "no-conditional-expect", run: runJestNoConditionalExpect})
  Register(jestRule{name: "no-conditional-in-test", run: runJestNoConditionalInTest})
  Register(jestRule{name: "no-disabled-tests", run: runJestDisabledTests})
  Register(jestRule{name: "no-done-callback", run: runJestNoDoneCallback})
  Register(jestRule{name: "no-duplicate-hooks", run: runJestNoDuplicateHooks})
  Register(jestRule{name: "no-export", run: runJestNoExport})
  Register(jestRule{name: "no-focused-tests", run: runJestFocusedTests})
  Register(jestRule{name: "no-hooks", run: runJestNoHooks})
  Register(jestRule{name: "no-identical-title", run: runJestNoIdenticalTitle})
  Register(jestRule{name: "no-standalone-expect", run: runJestNoStandaloneExpect})
  Register(jestRule{name: "no-test-prefixes", run: runJestNoTestPrefixes})
  Register(jestRule{name: "no-test-return-statement", run: runJestNoTestReturnStatement})
  Register(jestRule{name: "prefer-to-have-length", run: runJestPreferToHaveLength})
  Register(jestRule{name: "require-to-throw-message", run: runJestRequireToThrowMessage})
  Register(jestRule{name: "valid-describe-callback", run: runJestValidDescribeCallback})
  Register(jestRule{name: "valid-expect", run: runJestValidExpect})
  Register(jestRule{name: "valid-title", run: runJestValidTitle})
}
