package linthost

import (
  "encoding/json"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type cypressNoAssigningReturnValues struct{}
type cypressNoUnnecessaryWaiting struct{}
type cypressNoForce struct{}
type cypressNoPause struct{}
type cypressNoDebug struct{}
type cypressUnsafeToChainCommand struct{ optionsRule }
type cypressAssertionBeforeScreenshot struct{}
type cypressNoAsyncTests struct{}
type cypressNoAsyncBefore struct{}
type cypressNoAnd struct{}
type cypressNoChainedGet struct{}
type cypressNoXpath struct{}
type cypressRequireDataSelectors struct{}

func (cypressNoAssigningReturnValues) Name() string { return "cypress/no-assigning-return-values" }
func (cypressNoAssigningReturnValues) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVariableDeclaration, shimast.KindBinaryExpression}
}
func (cypressNoAssigningReturnValues) Check(ctx *Context, node *shimast.Node) {
  switch node.Kind {
  case shimast.KindVariableDeclaration:
    decl := node.AsVariableDeclaration()
    if decl == nil || decl.Initializer == nil || !isCypressCommandChain(ctx, decl.Initializer) {
      return
    }
    ctx.Report(node, "Do not assign the return value of a Cypress command.")
  case shimast.KindBinaryExpression:
    expr := node.AsBinaryExpression()
    if expr == nil || expr.OperatorToken == nil || expr.OperatorToken.Kind != shimast.KindEqualsToken {
      return
    }
    if isCypressCommandChain(ctx, expr.Right) {
      ctx.Report(node, "Do not assign the return value of a Cypress command.")
    }
  }
}

func (cypressNoUnnecessaryWaiting) Name() string { return "cypress/no-unnecessary-waiting" }
func (cypressNoUnnecessaryWaiting) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (cypressNoUnnecessaryWaiting) Check(ctx *Context, node *shimast.Node) {
  if cypressCommandOf(ctx, node) != "wait" {
    return
  }
  time := unwrapReferenceExpression(callArgument(node.AsCallExpression(), 0))
  if identifierText(time) != "" {
    time = unwrapReferenceExpression(constantInitializer(ctx, time))
  }
  if time != nil && time.Kind == shimast.KindNumericLiteral {
    ctx.Report(node, "Do not wait for arbitrary time periods.")
  }
}

func (cypressNoForce) Name() string { return "cypress/no-force" }
func (cypressNoForce) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (cypressNoForce) Check(ctx *Context, node *shimast.Node) {
  if cypressForceActionMethods[cypressCommandOf(ctx, node)] && callHasForceTrueOption(node.AsCallExpression()) {
    ctx.Report(node, "Do not use force: true with Cypress action commands.")
  }
}

func (cypressNoPause) Name() string { return "cypress/no-pause" }
func (cypressNoPause) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (cypressNoPause) Check(ctx *Context, node *shimast.Node) {
  if cypressCommandOf(ctx, node) == "pause" {
    ctx.Report(node, "Do not leave cy.pause() in committed Cypress specs.")
  }
}

func (cypressNoDebug) Name() string { return "cypress/no-debug" }
func (cypressNoDebug) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (cypressNoDebug) Check(ctx *Context, node *shimast.Node) {
  if cypressCommandOf(ctx, node) == "debug" {
    ctx.Report(node, "Do not leave cy.debug() in committed Cypress specs.")
  }
}

func (cypressUnsafeToChainCommand) ValidateOptions(raw json.RawMessage) error {
  return cypressUnsafeActionMethodsCache.validate(raw)
}

func (cypressUnsafeToChainCommand) Name() string { return "cypress/unsafe-to-chain-command" }
func (cypressUnsafeToChainCommand) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (cypressUnsafeToChainCommand) Check(ctx *Context, node *shimast.Node) {
  if method := cypressCommandOf(ctx, node); method != "" && isUnsafeCypressAction(ctx, method) &&
    cypressCallIsChainedIntoAnotherCommand(node) {
    ctx.Report(node, "Do not chain further commands after this Cypress action.")
  }
}

func (cypressAssertionBeforeScreenshot) Name() string {
  return "cypress/assertion-before-screenshot"
}
func (cypressAssertionBeforeScreenshot) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (cypressAssertionBeforeScreenshot) Check(ctx *Context, node *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(child *shimast.Node) {
    if cypressCommandOf(ctx, child) != "screenshot" || cypressScreenshotHasAssertion(ctx, child) {
      return
    }
    ctx.Report(child, "Add a Cypress assertion before taking a screenshot.")
  })
}

func cypressScreenshotHasAssertion(ctx *Context, node *shimast.Node) bool {
  if before := cypressCommandsBefore(ctx, node); len(before) != 0 {
    return isCypressAssertion(before[len(before)-1])
  }
  previous := cypressPreviousStatement(cypressContainingStatement(node))
  return previous != nil && previous.Kind == shimast.KindExpressionStatement &&
    isCypressAssertion(cypressCommandOf(ctx, unwrapReferenceExpression(previous.Expression())))
}

// isCypressAssertion reports whether a command checks the subject before it.
func isCypressAssertion(command string) bool {
  return command == "should" || command == "and"
}

func cypressContainingStatement(node *shimast.Node) *shimast.Node {
  for current := node; current != nil; current = current.Parent {
    if current.Parent == nil {
      continue
    }
    for _, stmt := range parentStatements(current.Parent) {
      if stmt == current {
        return current
      }
    }
  }
  return nil
}

// cypressPreviousStatement returns the statement in front of stmt. In front of
// the first one in a branch or a plain block stands the statement before that
// block. The body of a function or a loop has none, since it may run again.
func cypressPreviousStatement(stmt *shimast.Node) *shimast.Node {
  for stmt != nil {
    block := stmt.Parent
    siblings := parentStatements(block)
    if index := slices.Index(siblings, stmt); index > 0 {
      return siblings[index-1]
    }
    if block == nil || block.Kind != shimast.KindBlock || block.Parent == nil {
      return nil
    }
    switch block.Parent.Kind {
    case shimast.KindIfStatement, shimast.KindTryStatement, shimast.KindBlock, shimast.KindSourceFile, shimast.KindModuleBlock:
      stmt = cypressContainingStatement(block)
    default:
      return nil
    }
  }
  return nil
}

func (cypressNoAsyncTests) Name() string { return "cypress/no-async-tests" }
func (cypressNoAsyncTests) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (cypressNoAsyncTests) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if !isMochaCall(ctx, node, "it", "specify", "test") {
    return
  }
  if callback := lastFunctionArgument(call); callback != nil && hasAsyncModifier(callback) {
    ctx.Report(callback, "Do not use async Cypress test callbacks.")
  }
}

func (cypressNoAsyncBefore) Name() string { return "cypress/no-async-before" }
func (cypressNoAsyncBefore) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (cypressNoAsyncBefore) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if !isMochaCall(ctx, node, "before", "beforeEach") {
    return
  }
  if callback := lastFunctionArgument(call); callback != nil && hasAsyncModifier(callback) {
    ctx.Report(callback, "Do not use async Cypress before hooks.")
  }
}

func (cypressNoAnd) Name() string { return "cypress/no-and" }
func (cypressNoAnd) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (cypressNoAnd) Check(ctx *Context, node *shimast.Node) {
  if cypressCommandOf(ctx, node) != "and" {
    return
  }
  if before := cypressCommandsBefore(ctx, node); len(before) != 0 {
    if previous := before[len(before)-1]; isCypressAssertion(previous) || previous == "contains" {
      return
    }
  }
  ctx.Report(node, "Use .should() to start Cypress assertion chains.")
}

func (cypressNoChainedGet) Name() string { return "cypress/no-chained-get" }
func (cypressNoChainedGet) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (cypressNoChainedGet) Check(ctx *Context, node *shimast.Node) {
  if cypressCommandOf(ctx, node) == "get" && slices.Contains(cypressCommandsBefore(ctx, node), "get") {
    ctx.Report(node, "Do not chain cy.get(); use .find() from the previous subject.")
  }
}

func (cypressNoXpath) Name() string { return "cypress/no-xpath" }
func (cypressNoXpath) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (cypressNoXpath) Check(ctx *Context, node *shimast.Node) {
  if cypressCommandOf(ctx, node) == "xpath" {
    ctx.Report(node, "Do not use cy.xpath(); migrate to supported selectors.")
  }
}

func (cypressRequireDataSelectors) Name() string { return "cypress/require-data-selectors" }
func (cypressRequireDataSelectors) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (cypressRequireDataSelectors) Check(ctx *Context, node *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(child *shimast.Node) {
    call := child.AsCallExpression()
    if cypressCommandOf(ctx, child) != "get" {
      return
    }
    if call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
      return
    }
    arg := stripParens(call.Arguments.Nodes[0])
    selector, ok := cypressStaticSelectorText(ctx, arg, 0)
    if ok && !cypressSelectorStringUsesDataAttribute(selector) {
      ctx.Report(arg, "Use data-* attribute selectors with cy.get().")
    }
  })
}

// cypressImmediateMethods are the methods of `cy` that queue no command. They
// return their value at once.
var cypressImmediateMethods = []string{"now", "spy", "state", "stub"}

// cypressCommandsOf returns the names of the commands from `cy` up to the one
// that node queues, also through a variable that keeps the chain. It returns nil
// for every other node.
func cypressCommandsOf(ctx *Context, node *shimast.Node) []string {
  chain := testChainOf(ctx, cypressTool, node)
  if len(chain) < 2 || chain[0] != "cy" || slices.Contains(cypressImmediateMethods, chain[1]) {
    return nil
  }
  return chain[1:]
}

// cypressCommandOf returns the command that node queues, or "".
func cypressCommandOf(ctx *Context, node *shimast.Node) string {
  commands := cypressCommandsOf(ctx, node)
  if len(commands) == 0 {
    return ""
  }
  return commands[len(commands)-1]
}

// cypressCommandsBefore returns the commands in the chain in front of the one
// that node queues.
func cypressCommandsBefore(ctx *Context, node *shimast.Node) []string {
  commands := cypressCommandsOf(ctx, node)
  if len(commands) == 0 {
    return nil
  }
  return commands[:len(commands)-1]
}

// isCypressCommandChain reports whether the value of node can be a chain of
// Cypress commands. `cy[name]()` may also return something else.
func isCypressCommandChain(ctx *Context, node *shimast.Node) bool {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return false
  }
  if node.Kind == shimast.KindConditionalExpression {
    conditional := node.AsConditionalExpression()
    return isCypressCommandChain(ctx, conditional.WhenTrue) || isCypressCommandChain(ctx, conditional.WhenFalse)
  }
  commands := cypressCommandsOf(ctx, node)
  return len(commands) != 0 && commands[0] != ""
}

var cypressForceActionMethods = map[string]bool{
  "check":      true,
  "click":      true,
  "dblclick":   true,
  "focus":      true,
  "rightclick": true,
  "select":     true,
  "trigger":    true,
  "type":       true,
}

var cypressUnsafeActionMethods = map[string]bool{
  "blur":           true,
  "check":          true,
  "clear":          true,
  "click":          true,
  "dblclick":       true,
  "each":           true,
  "focus":          true,
  "rightclick":     true,
  "screenshot":     true,
  "scrollIntoView": true,
  "scrollTo":       true,
  "select":         true,
  "selectFile":     true,
  "spread":         true,
  "submit":         true,
  "trigger":        true,
  "type":           true,
  "uncheck":        true,
  "within":         true,
}

type cypressUnsafeActionMethodsOptions struct {
  Methods []string `json:"methods"`
}

var cypressUnsafeActionMethodsCache = newJSONOptionsCache[cypressUnsafeActionMethodsOptions](nil)

func isUnsafeCypressAction(ctx *Context, method string) bool {
  if cypressUnsafeActionMethods[method] {
    return true
  }
  options, _ := cypressUnsafeActionMethodsCache.getForContext(ctx)
  for _, extra := range options.Methods {
    if method == extra {
      return true
    }
  }
  return false
}

func callHasForceTrueOption(call *shimast.CallExpression) bool {
  if call == nil || call.Arguments == nil {
    return false
  }
  for _, arg := range call.Arguments.Nodes {
    if objectLiteralHasBooleanProperty(stripParens(arg), "force", true) {
      return true
    }
  }
  return false
}

func objectLiteralHasBooleanProperty(node *shimast.Node, property string, value bool) bool {
  if node == nil || node.Kind != shimast.KindObjectLiteralExpression {
    return false
  }
  obj := node.AsObjectLiteralExpression()
  if obj == nil || obj.Properties == nil {
    return false
  }
  for _, prop := range obj.Properties.Nodes {
    if prop == nil || prop.Kind != shimast.KindPropertyAssignment {
      continue
    }
    assignment := prop.AsPropertyAssignment()
    if assignment == nil || !namesKey(assignment.Name(), property) {
      continue
    }
    if actual, ok := isLiteralBoolean(stripParens(assignment.Initializer)); ok && actual == value {
      return true
    }
  }
  return false
}

func cypressCallIsChainedIntoAnotherCommand(node *shimast.Node) bool {
  child, parent := outsideWrappers(node)
  if parent == nil {
    return false
  }
  member, ok := referenceMemberParts(parent)
  return ok && member.object == child && isCalleeOfCall(parent)
}

// isMochaCall reports whether node calls one of the functions of Mocha, or a
// member of it such as `it.only`.
func isMochaCall(ctx *Context, node *shimast.Node, names ...string) bool {
  chain := testChainOf(ctx, cypressTool, node)
  return len(chain) != 0 && slices.Contains(names, chain[0])
}

func lastFunctionArgument(call *shimast.CallExpression) *shimast.Node {
  if call == nil || call.Arguments == nil {
    return nil
  }
  for i := len(call.Arguments.Nodes) - 1; i >= 0; i-- {
    arg := unwrapReferenceExpression(call.Arguments.Nodes[i])
    if arg != nil && isFunctionLikeKind(arg) {
      return arg
    }
  }
  return nil
}

// cypressStaticSelectorText returns the text of a selector that the source tells.
// depth counts the constants already followed, since two can name each other.
func cypressStaticSelectorText(ctx *Context, node *shimast.Node, depth int) (string, bool) {
  node = unwrapReferenceExpression(node)
  if node == nil || depth > 8 {
    return "", false
  }
  switch node.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return stringLiteralText(node), true
  case shimast.KindIdentifier:
    return cypressStaticSelectorText(ctx, constantInitializer(ctx, node), depth+1)
  case shimast.KindConditionalExpression:
    cond := node.AsConditionalExpression()
    if cond == nil {
      return "", false
    }
    left, leftOK := cypressStaticSelectorText(ctx, cond.WhenTrue, depth)
    right, rightOK := cypressStaticSelectorText(ctx, cond.WhenFalse, depth)
    if !leftOK || !rightOK {
      return "", false
    }
    if cypressSelectorStringUsesDataAttribute(left) && cypressSelectorStringUsesDataAttribute(right) {
      return "[data-*]", true
    }
    return ".invalid", true
  case shimast.KindTemplateExpression:
    text := strings.TrimSpace(nodeText(ctx.File, node))
    if strings.HasPrefix(text, "`") && strings.HasSuffix(text, "`") {
      return strings.Trim(text, "`"), true
    }
  }
  return "", false
}

func cypressSelectorStringUsesDataAttribute(selector string) bool {
  selector = strings.TrimSpace(selector)
  if strings.HasPrefix(selector, "@") {
    return true
  }
  lower := strings.ToLower(selector)
  return strings.HasPrefix(lower, "[data-") && strings.Contains(lower, "]")
}

func init() {
  Register(cypressNoAssigningReturnValues{})
  Register(cypressNoUnnecessaryWaiting{})
  Register(cypressNoForce{})
  Register(cypressNoPause{})
  Register(cypressNoDebug{})
  Register(cypressUnsafeToChainCommand{})
  Register(cypressAssertionBeforeScreenshot{})
  Register(cypressNoAsyncTests{})
  Register(cypressNoAsyncBefore{})
  Register(cypressNoAnd{})
  Register(cypressNoChainedGet{})
  Register(cypressNoXpath{})
  Register(cypressRequireDataSelectors{})
}
