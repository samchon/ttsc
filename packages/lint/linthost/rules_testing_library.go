package linthost

import (
  "cmp"
  "encoding/json"
  "errors"
  "path"
  "regexp"
  "slices"
  "strings"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type testingLibraryRule struct {
  name string
}

// testingLibraryOptionsRule marks the one rule in the shared SourceFile
// dispatcher whose public contract includes an options object. Embedding the
// base rule keeps dispatch shared while leaving every sibling genuinely
// optionless in the registry.
type testingLibraryOptionsRule struct {
  testingLibraryRule
  optionsRule
}

func (testingLibraryOptionsRule) ValidateOptions(raw json.RawMessage) error {
  return cmp.Or(validatePatternOptions(raw, "testIdPattern"), testingLibraryConsistentDataTestIDOptionsCache.validate(raw))
}

func (r testingLibraryRule) Name() string { return "testing-library/" + r.name }
func (r testingLibraryRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (r testingLibraryRule) Check(ctx *Context, node *shimast.Node) {
  state := testingLibraryStateOf(ctx)
  switch r.name {
  case "consistent-data-testid":
    // The components that carry the attribute do not import the library.
    reportInconsistentDataTestIDs(ctx)
    return
  case "no-dom-import":
    state.reportDOMImports(ctx)
    return
  }
  if !state.hasTestingLibrary {
    return
  }
  switch r.name {
  case "await-async-events":
    state.reportUnhandledPromises(ctx, isUserEventCallee, "Handle the Promise returned by async user-event methods.")
  case "await-async-queries":
    state.reportUnhandledPromises(ctx, isQueryCallee(queryAsync), "Handle the Promise returned by async Testing Library queries.")
  case "await-async-utils":
    state.reportUnhandledPromises(ctx, isAsyncUtilCallee, "Handle the Promise returned by async Testing Library utilities.")
  case "no-await-sync-events":
    state.reportAwaited(ctx, isFireEventCallee, "Do not await synchronous fireEvent calls.")
  case "no-await-sync-queries":
    state.reportAwaited(ctx, isQueryCallee(querySync), "Do not await synchronous Testing Library queries.")
  case "no-container":
    state.reportContainerAccess(ctx)
  case "no-debugging-utils":
    state.reportCalls(ctx, isDebugCallee, "Remove Testing Library debugging utilities from committed tests.")
  case "no-global-regexp-flag-in-query":
    state.reportGlobalRegexQueries(ctx)
  case "no-manual-cleanup":
    state.reportManualCleanup(ctx)
  case "no-node-access":
    state.reportNodeAccess(ctx)
  case "no-promise-in-fire-event":
    state.reportPromiseInFireEvent(ctx)
  case "no-render-in-lifecycle":
    state.reportRenderInLifecycle(ctx)
  case "no-test-id-queries":
    state.reportCalls(ctx, func(callee []string) bool {
      return isQueryCallee(queryAny)(callee) && strings.Contains(callee[len(callee)-1], "ByTestId")
    }, "Avoid Testing Library test-id queries when accessible queries are possible.")
  case "no-unnecessary-act":
    state.reportUnnecessaryAct(ctx)
  case "no-wait-for-multiple-assertions":
    state.reportWaitForMultipleAssertions(ctx)
  case "no-wait-for-side-effects":
    state.reportWaitForSideEffects(ctx)
  case "no-wait-for-snapshot":
    state.reportWaitForSnapshot(ctx)
  case "prefer-explicit-assert":
    state.reportPreferExplicitAssert(ctx)
  case "prefer-find-by":
    state.reportPreferFindBy(ctx)
  case "prefer-implicit-assert":
    state.reportPreferImplicitAssert(ctx)
  case "prefer-presence-queries":
    state.reportPreferPresenceQueries(ctx)
  case "prefer-query-by-disappearance":
    state.reportPreferQueryByDisappearance(ctx)
  case "prefer-query-matchers":
    state.reportPreferQueryMatchers(ctx)
  case "prefer-screen-queries":
    state.reportPreferScreenQueries(ctx)
  case "prefer-user-event":
    state.reportPreferUserEvent(ctx)
  case "prefer-user-event-setup":
    state.reportCalls(ctx, func(callee []string) bool {
      return isUserEventCallee(callee) && callee[0] == "userEvent"
    }, "Use userEvent.setup() and call methods on the returned user object.")
  case "render-result-naming-convention":
    state.reportRenderResultNames(ctx)
  }
}

// A path tells what an expression of a test stands for. It starts at an export
// of Testing Library or at one of these values, and the members read from it
// follow: `rtl.screen.getByText` gives screen, getByText. The path of the whole
// module is empty, and that of anything else is nil.
const (
  testingLibraryRendered = "render()"
  testingLibraryWithin   = "within()"
  testingLibraryUser     = "userEvent.setup()"
  testingLibraryElement  = "element"
  testingLibraryElements = "elements"
  // testingLibraryReact is React itself, whose `act` the library shares.
  testingLibraryReact = "react"
)

// testingLibraryAssertion is a matcher called on the result of a query.
type testingLibraryAssertion struct {
  node    *shimast.Node
  matcher string
  // presence is 1 when the matcher asks for an element, -1 when it asks for
  // none, and 0 when it asks something else.
  presence int
  // query is the call of the query, behind an `await`.
  query *shimast.Node
  kind  testingLibraryQueryKind
}

type testingLibraryState struct {
  hasTestingLibrary bool

  imports []*shimast.Node
  // imported holds the path of each name that an import declares.
  imported map[string][]string
  // declared holds the path of each name that a variable declares.
  declared map[*shadowBinding][]string
  // callees holds the path of the callee of each call.
  callees map[*shimast.Node][]string
  // calls are the calls with such a path.
  calls      []*shimast.Node
  assertions []testingLibraryAssertion
  // presences holds the presence that is asserted of a query.
  presences map[*shimast.Node]int
}

type testingLibraryStateKey struct{}

// testingLibraryStateOf returns the state every rule of the family reads. No rule
// changes it, so the walk of a file builds it once.
func testingLibraryStateOf(ctx *Context) *testingLibraryState {
  if cached, ok := ctx.fileValue(testingLibraryStateKey{}); ok {
    return cached.(*testingLibraryState)
  }
  state := collectTestingLibraryState(ctx)
  ctx.setFileValue(testingLibraryStateKey{}, state)
  return state
}

func collectTestingLibraryState(ctx *Context) *testingLibraryState {
  state := &testingLibraryState{
    imported:  map[string][]string{},
    declared:  map[*shadowBinding][]string{},
    callees:   map[*shimast.Node][]string{},
    presences: map[*shimast.Node]int{},
  }
  if ctx == nil || ctx.File == nil {
    return state
  }
  for _, stmt := range ctx.File.Statements.Nodes {
    if stmt == nil || stmt.Kind != shimast.KindImportDeclaration {
      continue
    }
    state.imports = append(state.imports, stmt)
    state.collectImport(stmt)
  }
  if !state.hasTestingLibrary {
    // Only no-dom-import runs here, and it reads the imports alone.
    return state
  }
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    if state.calleePath(ctx, node) != nil {
      state.calls = append(state.calls, node)
    }
  })
  forEachTestCall(ctx, unitTestTool, func(node *shimast.Node, _ *shimast.CallExpression, chain []string) {
    state.collectAssertion(ctx, node, chain)
  })
  return state
}

func (s *testingLibraryState) collectImport(node *shimast.Node) {
  decl := node.AsImportDeclaration()
  module := stringLiteralText(decl.ModuleSpecifier)
  if strings.HasPrefix(module, "@testing-library/") {
    s.hasTestingLibrary = true
  }
  if decl.ImportClause == nil {
    return
  }
  clause := decl.ImportClause.AsImportClause()
  if name := identifierText(clause.Name()); name != "" {
    s.imported[name] = importedTestingLibraryPath(module, "default")
  }
  bindings := clause.NamedBindings
  if bindings == nil {
    return
  }
  switch bindings.Kind {
  case shimast.KindNamedImports:
    for _, spec := range bindings.AsNamedImports().Elements.Nodes {
      imported := moduleExportNameText(spec.AsImportSpecifier().PropertyName)
      if imported == "" {
        imported = identifierText(spec.Name())
      }
      s.imported[identifierText(spec.Name())] = importedTestingLibraryPath(module, imported)
    }
  case shimast.KindNamespaceImport:
    s.imported[identifierText(bindings.Name())] = importedTestingLibraryPath(module, "default")
  }
}

// importedTestingLibraryPath returns the path of an export of a module. The
// default export stands for the whole module, as a namespace import does.
func importedTestingLibraryPath(module, name string) []string {
  switch module {
  case "react", "react-dom/test-utils", "preact/test-utils", "react-test-renderer":
    // Testing Library hands on this `act`.
    if name == "default" {
      return []string{testingLibraryReact}
    }
    return testingLibraryMember([]string{testingLibraryReact}, name, true)
  }
  if !strings.HasPrefix(module, "@testing-library/") {
    return nil
  }
  if strings.HasPrefix(module, "@testing-library/user-event") && (name == "default" || name == "userEvent") {
    return []string{"userEvent"}
  }
  if name == "default" {
    return []string{}
  }
  return testingLibraryMember([]string{}, name, true)
}

// testingLibraryMember returns the path of a member of the value at path. The
// key is known unless an expression computes it.
func testingLibraryMember(path []string, key string, known bool) []string {
  if path == nil {
    return nil
  }
  if len(path) == 1 {
    switch path[0] {
    case testingLibraryElement:
      return nil
    case testingLibraryElements:
      if !known || strings.Trim(key, "0123456789") == "" {
        return []string{testingLibraryElement}
      }
      return nil
    case testingLibraryReact:
      if key == "act" {
        return []string{key}
      }
      return nil
    }
  }
  if !known {
    return nil
  }
  if len(path) != 0 {
    return slices.Concat(path, []string{key})
  }
  switch key {
  case "screen", "fireEvent", "createEvent", "userEvent", "render", "cleanup", "waitFor", "waitForElementToBeRemoved",
    "within", "getQueriesForElement", "act":
    return []string{key}
  }
  if isTestingLibraryQueryName(key) || isDebugUtility(key) {
    return []string{key}
  }
  return nil
}

// testingLibraryResult returns the path of what a call of callee gives. An
// `await` in front of it changes nothing.
func testingLibraryResult(callee []string) []string {
  if kind := testingLibraryQueryKindOf(callee); kind != 0 {
    if strings.Contains(callee[len(callee)-1], "AllBy") {
      return []string{testingLibraryElements}
    }
    return []string{testingLibraryElement}
  }
  switch len(callee) {
  case 1:
    switch callee[0] {
    case "render":
      return []string{testingLibraryRendered}
    case "within", "getQueriesForElement":
      return []string{testingLibraryWithin}
    }
  case 2:
    if callee[1] == "setup" && (callee[0] == "userEvent" || callee[0] == testingLibraryUser) {
      return []string{testingLibraryUser}
    }
  }
  return nil
}

func (s *testingLibraryState) pathOf(ctx *Context, node *shimast.Node) []string {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return nil
  }
  switch node.Kind {
  case shimast.KindIdentifier:
    return s.pathOfName(ctx, node)
  case shimast.KindAwaitExpression:
    return s.pathOf(ctx, node.Expression())
  case shimast.KindCallExpression:
    return testingLibraryResult(s.calleePath(ctx, node))
  }
  member, ok := referenceMemberParts(node)
  if !ok || member.private {
    return nil
  }
  key := ""
  if member.staticKey != nil {
    key = *member.staticKey
  }
  return testingLibraryMember(s.pathOf(ctx, member.object), key, member.staticKey != nil)
}

func (s *testingLibraryState) calleePath(ctx *Context, call *shimast.Node) []string {
  path, known := s.callees[call]
  if !known {
    path = s.pathOf(ctx, call.Expression())
    s.callees[call] = path
  }
  return path
}

func (s *testingLibraryState) pathOfName(ctx *Context, identifier *shimast.Node) []string {
  binding := lexicalScopesOf(ctx, identifier).bindingOf(identifier)
  if binding == nil {
    return nil
  }
  switch binding.declaration.Kind {
  case shimast.KindImportClause, shimast.KindImportSpecifier, shimast.KindNamespaceImport:
    return s.imported[identifierText(identifier)]
  }
  if isAmbientDeclaration(binding.declaration) {
    // The ambient name only types the import beside it.
    return s.imported[identifierText(identifier)]
  }
  if path, known := s.declared[binding]; known {
    return path
  }
  // A declaration that reads itself finds nothing.
  s.declared[binding] = nil
  path := s.pathOfVariable(ctx, binding)
  s.declared[binding] = path
  return path
}

func (s *testingLibraryState) pathOfVariable(ctx *Context, binding *shadowBinding) []string {
  if binding.declaration.Kind != shimast.KindVariableDeclaration {
    return nil
  }
  members, ok := destructuredNames(binding.name, binding.declaration)
  if !ok {
    return nil
  }
  path := s.pathOf(ctx, binding.declaration.Initializer())
  for _, member := range members {
    path = testingLibraryMember(path, member, true)
  }
  if isElementPath(path) && securityFactsOf(ctx).writes(ctx, binding) {
    // A later value may be an element the test made itself.
    return nil
  }
  return path
}

// isElementPath reports whether path stands for nodes of the document.
func isElementPath(path []string) bool {
  return len(path) == 1 && (path[0] == testingLibraryElement || path[0] == testingLibraryElements) || isContainerPath(path)
}

// isContainerPath reports whether path is the `container` of a render result.
func isContainerPath(path []string) bool {
  return len(path) == 2 && path[0] == testingLibraryRendered && path[1] == "container"
}

func (s *testingLibraryState) collectAssertion(ctx *Context, node *shimast.Node, chain []string) {
  last := len(chain) - 1
  if last == 0 || chain[0] != "expect" {
    return
  }
  query := unwrapReferenceExpression(assertedValue(node))
  if query == nil {
    return
  }
  if query.Kind == shimast.KindAwaitExpression {
    query = unwrapReferenceExpression(query.Expression())
  }
  if query.Kind != shimast.KindCallExpression {
    return
  }
  kind := testingLibraryQueryKindOf(s.calleePath(ctx, query))
  if kind == 0 {
    return
  }
  presence := 0
  switch chain[last] {
  case "toBeInTheDocument", "toBeOnTheScreen", "toBeTruthy", "toBeDefined":
    presence = 1
  case "toBeNull", "toBeFalsy":
    presence = -1
  }
  if slices.Contains(chain[1:last], "not") {
    presence = -presence
  }
  s.presences[query] = presence
  s.assertions = append(s.assertions, testingLibraryAssertion{
    node: node, matcher: chain[last], presence: presence, query: query, kind: kind,
  })
}

// assertedValue returns what the `expect` of an assertion takes, or nil. The
// assertion is the call of the matcher.
func assertedValue(assertion *shimast.Node) *shimast.Node {
  // The first call of the chain is that of `expect`.
  var expect *shimast.Node
  for part := unwrapReferenceExpression(assertion.Expression()); part != nil; {
    if part.Kind == shimast.KindCallExpression {
      expect = part
    }
    before, _, _ := callChainStep(part)
    part = unwrapReferenceExpression(before)
  }
  if expect == nil || len(expect.Arguments()) == 0 {
    return nil
  }
  return expect.Arguments()[0]
}

// calleeMatch tells whether a call belongs to a rule by the path of its callee,
// which is nil for a call of something else.
type calleeMatch func(callee []string) bool

func (s *testingLibraryState) reportCalls(ctx *Context, match calleeMatch, message string) {
  for _, node := range s.calls {
    if match(s.callees[node]) {
      ctx.Report(node, message)
    }
  }
}

func (s *testingLibraryState) reportUnhandledPromises(ctx *Context, match calleeMatch, message string) {
  for _, node := range s.calls {
    if match(s.callees[node]) && !isPromiseHandled(ctx, node) {
      ctx.Report(node, message)
    }
  }
}

func (s *testingLibraryState) reportAwaited(ctx *Context, match calleeMatch, message string) {
  for _, node := range s.calls {
    if !match(s.callees[node]) {
      continue
    }
    if _, parent := outsideWrappers(node); parent != nil && parent.Kind == shimast.KindAwaitExpression {
      ctx.Report(node, message)
    }
  }
}

// containsCallOf reports whether node holds a call that match accepts.
func (s *testingLibraryState) containsCallOf(node *shimast.Node, match calleeMatch) bool {
  return containsNode(node, func(child *shimast.Node) bool {
    return child.Kind == shimast.KindCallExpression && match(s.callees[child])
  })
}

// reportContainerAccess reports the calls of what the container holds. The
// container itself may go to an assertion or to `within`.
func (s *testingLibraryState) reportContainerAccess(ctx *Context) {
  s.reportCalls(ctx, func(callee []string) bool {
    return len(callee) > 2 && isContainerPath(callee[:2])
  }, "Avoid the methods of `container`; use screen queries instead.")
}

func (s *testingLibraryState) reportDOMImports(ctx *Context) {
  for _, node := range s.imports {
    if stringLiteralText(node.AsImportDeclaration().ModuleSpecifier) == "@testing-library/dom" {
      ctx.Report(node, "Import from the framework Testing Library package instead of @testing-library/dom.")
    }
  }
}

func (s *testingLibraryState) reportGlobalRegexQueries(ctx *Context) {
  report := func(node *shimast.Node) {
    value := tracedValue(ctx, node)
    if value != nil && value.Kind == shimast.KindRegularExpressionLiteral && regexLiteralHasGlobalFlag(ctx.File, value) {
      ctx.Report(node, "Do not use the global RegExp flag in Testing Library queries.")
    }
  }
  for _, node := range s.calls {
    if !isQueryCallee(queryAny)(s.callees[node]) {
      continue
    }
    for _, argument := range node.Arguments() {
      report(argument)
      if name := objectPropertyValue(unwrapReferenceExpression(argument), "name"); name != nil {
        report(name)
      }
    }
  }
}

func (s *testingLibraryState) reportNodeAccess(ctx *Context) {
  kinds := []shimast.Kind{shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression}
  forEachFileNodeOf(ctx, kinds, func(node *shimast.Node) {
    member, ok := referenceMemberParts(node)
    if !ok || member.staticKey == nil || member.private {
      return
    }
    acts := isNodeActionName(*member.staticKey) && isCalleeOfCall(node)
    if !acts && !isNodeAccessName(*member.staticKey) {
      return
    }
    // An action on the container belongs to no-container.
    if path := s.pathOf(ctx, member.object); !acts && isContainerPath(path) || slices.Equal(path, []string{testingLibraryElement}) {
      ctx.Report(node, "Avoid direct DOM node access; use Testing Library queries and matchers.")
    }
  })
}

// reportManualCleanup reports the calls of `cleanup` and the places that pass it
// on, as `afterEach(cleanup)` does. A variable that keeps it is judged by its uses.
func (s *testingLibraryState) reportManualCleanup(ctx *Context) {
  if !strings.Contains(ctx.File.Text(), "cleanup") {
    return
  }
  isCleanup := isCalleeNamed("cleanup")
  kinds := []shimast.Kind{
    shimast.KindCallExpression, shimast.KindIdentifier,
    shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression,
  }
  forEachFileNodeOf(ctx, kinds, func(node *shimast.Node) {
    switch node.Kind {
    case shimast.KindCallExpression:
      if isCleanup(s.callees[node]) {
        ctx.Report(node, "Testing Library cleanup is automatic; remove manual cleanup().")
      }
      return
    case shimast.KindIdentifier:
      if !isValueReference(node) {
        return
      }
    }
    if _, parent := outsideWrappers(node); isCalleeOfCall(node) || parent != nil && parent.Kind == shimast.KindVariableDeclaration {
      return
    }
    if isCleanup(s.pathOf(ctx, node)) {
      ctx.Report(node, "Testing Library cleanup is automatic; remove manual cleanup().")
    }
  })
}

// reportPreferUserEvent reports the events that userEvent has a method for.
func (s *testingLibraryState) reportPreferUserEvent(ctx *Context) {
  for _, node := range s.calls {
    if callee := s.callees[node]; isFireEventCallee(callee) && isUserEventEquivalent(s.firedEvent(ctx, node, callee)) {
      ctx.Report(node, "Use userEvent instead of fireEvent for user interactions.")
    }
  }
}

// firedEvent returns the name of the event that a call of fireEvent sends:
// `fireEvent.click(element)`, or `fireEvent(element, event)` with an event that
// createEvent made. It is empty for another event.
func (s *testingLibraryState) firedEvent(ctx *Context, node *shimast.Node, callee []string) string {
  if len(callee) == 2 {
    return callee[1]
  }
  arguments := node.Arguments()
  if len(arguments) < 2 {
    return ""
  }
  event := tracedValue(ctx, arguments[1])
  if event == nil || event.Kind != shimast.KindCallExpression {
    return ""
  }
  maker := s.callees[event]
  if len(maker) == 0 || maker[0] != "createEvent" {
    return ""
  }
  if len(maker) == 2 {
    return maker[1]
  }
  if len(event.Arguments()) == 0 {
    return ""
  }
  name, kind, _ := constantValue(ctx, event.Arguments()[0])
  if kind != "string" {
    return ""
  }
  return name
}

// reportPromiseInFireEvent reads the first argument, which is the element. An
// `await` in front of a promise gives the element that fireEvent needs.
func (s *testingLibraryState) reportPromiseInFireEvent(ctx *Context) {
  for _, node := range s.calls {
    arguments := node.Arguments()
    if !isFireEventCallee(s.callees[node]) || len(arguments) == 0 {
      continue
    }
    if s.isPromise(ctx, tracedValue(ctx, arguments[0])) {
      ctx.Report(node, "Do not pass a Promise to fireEvent; await it first.")
    }
  }
}

// isPromise reports whether node makes a promise: a call of an async query,
// utility or user event, of a static method of Promise, or `new Promise`.
func (s *testingLibraryState) isPromise(ctx *Context, node *shimast.Node) bool {
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindNewExpression:
    return isGlobalObject(ctx, node.Expression(), "Promise")
  case shimast.KindCallExpression:
    callee := s.callees[node]
    if isQueryCallee(queryAsync)(callee) || isAsyncUtilCallee(callee) || isUserEventCallee(callee) {
      return true
    }
    member, ok := referenceMemberParts(unwrapReferenceExpression(node.Expression()))
    return ok && isGlobalObject(ctx, member.object, "Promise")
  }
  return false
}

func (s *testingLibraryState) reportRenderInLifecycle(ctx *Context) {
  for _, node := range s.calls {
    if isCalleeNamed("render")(s.callees[node]) && isInsideLifecycleCallback(ctx, node) {
      ctx.Report(node, "Do not call render inside test lifecycle hooks.")
    }
  }
}

func (s *testingLibraryState) reportUnnecessaryAct(ctx *Context) {
  for _, node := range s.calls {
    arguments := node.Arguments()
    if !isCalleeNamed("act")(s.callees[node]) || len(arguments) == 0 {
      continue
    }
    // Other code beside such a call can stay in an act() of its own.
    switch body := functionBody(arguments[0]); {
    case s.containsCallOf(arguments[0], isUpdatingCallee), s.runsLibraryCall(body):
      ctx.Report(node.Expression(), "Testing Library already wraps its calls in act().")
    case body != nil && body.Kind == shimast.KindBlock && len(body.Statements()) == 0:
      ctx.Report(node.Expression(), "Do not wrap an empty callback in act().")
    }
  }
}

// runsLibraryCall reports whether a statement of a function body, or its result,
// is a call of Testing Library itself, behind an `await` or not.
func (s *testingLibraryState) runsLibraryCall(body *shimast.Node) bool {
  if body == nil {
    return false
  }
  runs := func(node *shimast.Node) bool {
    node = unwrapReferenceExpression(node)
    if node != nil && node.Kind == shimast.KindAwaitExpression {
      node = unwrapReferenceExpression(node.Expression())
    }
    callee := s.callees[node]
    return isQueryCallee(queryAny)(callee) || isAsyncUtilCallee(callee) || isUpdatingCallee(callee)
  }
  if body.Kind != shimast.KindBlock {
    return runs(body)
  }
  return slices.ContainsFunc(body.Statements(), func(statement *shimast.Node) bool {
    switch statement.Kind {
    case shimast.KindExpressionStatement, shimast.KindReturnStatement:
      return runs(statement.Expression())
    }
    return false
  })
}

// reportWaitForMultipleAssertions reports an assertion on a value that a
// statement before it asserts already. Upstream lets assertions on different
// values wait together.
func (s *testingLibraryState) reportWaitForMultipleAssertions(ctx *Context) {
  s.forEachWaitFor(func(_, body *shimast.Node) {
    if body.Kind != shimast.KindBlock {
      return
    }
    asserted := map[string]bool{}
    for _, statement := range body.Statements() {
      if statement.Kind != shimast.KindExpressionStatement {
        continue
      }
      assertion := unwrapReferenceExpression(statement.Expression())
      if assertion.Kind == shimast.KindAwaitExpression {
        assertion = unwrapReferenceExpression(assertion.Expression())
      }
      if chain := testChainOf(ctx, unitTestTool, assertion); len(chain) == 0 || chain[0] != "expect" {
        continue
      }
      value := assertedValue(assertion)
      if value == nil {
        continue
      }
      text := nodeText(ctx.File, value)
      if asserted[text] {
        ctx.Report(assertion, "Keep only one assertion on a value inside waitFor().")
      }
      asserted[text] = true
    }
  })
}

func (s *testingLibraryState) reportWaitForSideEffects(ctx *Context) {
  s.forEachWaitFor(func(name, body *shimast.Node) {
    if s.containsCallOf(body, isUpdatingCallee) {
      ctx.Report(name, "Do not run side effects inside waitFor().")
    }
  })
}

func (s *testingLibraryState) reportWaitForSnapshot(ctx *Context) {
  s.forEachWaitFor(func(name, body *shimast.Node) {
    if containsNode(body, func(child *shimast.Node) bool {
      if child.Kind != shimast.KindCallExpression {
        return false
      }
      chain := testChainOf(ctx, unitTestTool, child)
      if len(chain) < 2 || chain[0] != "expect" {
        return false
      }
      matcher := chain[len(chain)-1]
      return matcher == "toMatchSnapshot" || matcher == "toMatchInlineSnapshot"
    }) {
      ctx.Report(name, "Do not create snapshots inside waitFor().")
    }
  })
}

func (s *testingLibraryState) reportPreferFindBy(ctx *Context) {
  s.forEachWaitFor(func(name, body *shimast.Node) {
    if containsNode(body, func(child *shimast.Node) bool {
      // findBy* waits for the element alone, not for its text or its value.
      return isQueryCallee(queryGet)(s.callees[child]) && (isResultOfStatement(child) || s.presences[child] > 0)
    }) {
      ctx.Report(name, "Use findBy* queries instead of waitFor() around getBy* queries.")
    }
  })
}

func (s *testingLibraryState) reportPreferExplicitAssert(ctx *Context) {
  for _, node := range s.calls {
    if !isQueryCallee(queryGet | queryAsync)(s.callees[node]) {
      continue
    }
    _, parent := outsideWrappers(node)
    if parent != nil && parent.Kind == shimast.KindAwaitExpression {
      _, parent = outsideWrappers(parent)
    }
    if parent != nil && parent.Kind == shimast.KindExpressionStatement {
      ctx.Report(node, "Wrap standalone Testing Library queries in an explicit assertion.")
    }
  }
}

func (s *testingLibraryState) reportPreferImplicitAssert(ctx *Context) {
  for _, assertion := range s.assertions {
    if assertion.presence > 0 && assertion.kind&(queryGet|queryAsync) != 0 {
      ctx.Report(assertion.node, "Prefer the implicit assertion from getBy* or findBy* queries.")
    }
  }
}

func (s *testingLibraryState) reportPreferPresenceQueries(ctx *Context) {
  for _, assertion := range s.assertions {
    if assertion.presence > 0 && assertion.kind == queryQuery {
      ctx.Report(assertion.query, "Use getBy* queries for presence assertions.")
    }
    if assertion.presence < 0 && assertion.kind == queryGet {
      ctx.Report(assertion.query, "Use queryBy* queries for absence assertions.")
    }
  }
}

func (s *testingLibraryState) reportPreferQueryByDisappearance(ctx *Context) {
  const message = "Use queryBy* queries when waiting for disappearance."
  throws := isQueryCallee(queryGet | queryAsync)
  s.forEachWaitFor(func(name, body *shimast.Node) {
    if containsNode(body, func(child *shimast.Node) bool {
      return throws(s.callees[child]) && s.presences[child] < 0
    }) {
      ctx.Report(name, message)
    }
  })
  for _, node := range s.calls {
    arguments := node.Arguments()
    if !isCalleeNamed("waitForElementToBeRemoved")(s.callees[node]) || len(arguments) == 0 {
      continue
    }
    // It takes the element or a callback that finds it.
    argument := unwrapReferenceExpression(arguments[0])
    if throws(s.callees[argument]) || containsNode(functionBody(argument), func(child *shimast.Node) bool {
      return throws(s.callees[child]) && isResultOfStatement(child)
    }) {
      ctx.Report(calledName(node), message)
    }
  }
}

func (s *testingLibraryState) reportPreferQueryMatchers(ctx *Context) {
  for _, assertion := range s.assertions {
    switch assertion.matcher {
    case "toBeNull", "toBeTruthy", "toBeFalsy":
      ctx.Report(assertion.node, "Use jest-dom document matchers with Testing Library queries.")
    }
  }
}

func (s *testingLibraryState) reportPreferScreenQueries(ctx *Context) {
  for _, node := range s.calls {
    callee := s.callees[node]
    if !isQueryCallee(queryAny)(callee) || len(callee) == 2 && callee[0] != testingLibraryRendered {
      continue
    }
    if unwrapReferenceExpression(node.Expression()).Kind == shimast.KindIdentifier {
      ctx.Report(node, "Use screen.* queries instead of destructured render queries.")
    } else {
      ctx.Report(node, "Use screen.* queries instead of render result queries.")
    }
  }
}

func (s *testingLibraryState) reportRenderResultNames(ctx *Context) {
  forEachFileNode(ctx, shimast.KindVariableDeclaration, func(node *shimast.Node) {
    rendered := unwrapReferenceExpression(node.Initializer())
    if rendered != nil && rendered.Kind == shimast.KindAwaitExpression {
      rendered = unwrapReferenceExpression(rendered.Expression())
    }
    if !isCalleeNamed("render")(s.callees[rendered]) {
      return
    }
    switch identifierText(node.Name()) {
    case "", "view", "utils", "renderResult":
      return
    }
    ctx.Report(node.Name(), "Name render() results `view`, `utils`, or destructure the needed queries.")
  })
}

type decodedTestingLibraryConsistentDataTestIDOptions struct {
  testIDPattern string
  attrs         map[string]bool
  customMessage string
}

var testingLibraryConsistentDataTestIDOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (decodedTestingLibraryConsistentDataTestIDOptions, error) {
  var opts testingLibraryConsistentDataTestIDOptions
  if len(raw) > 0 {
    if err := json.Unmarshal(raw, &opts); err != nil {
      return decodedTestingLibraryConsistentDataTestIDOptions{}, err
    }
  }
  if attribute := opts.TestIDAttribute; len(attribute) != 0 {
    var one string
    var several []string
    if json.Unmarshal(attribute, &one) != nil && json.Unmarshal(attribute, &several) != nil {
      return decodedTestingLibraryConsistentDataTestIDOptions{}, errors.New(`option "testIdAttribute" must be a string or an array of strings`)
    }
  }
  if opts.TestIDPattern == "" {
    return decodedTestingLibraryConsistentDataTestIDOptions{}, nil
  }
  return decodedTestingLibraryConsistentDataTestIDOptions{
    testIDPattern: opts.TestIDPattern,
    attrs:         opts.testIDAttributes(),
    customMessage: opts.CustomMessage,
  }, nil
})

func reportInconsistentDataTestIDs(ctx *Context) {
  if !fileHasNodeOf(ctx, shimast.KindJsxAttribute) {
    return
  }
  decoded, err := testingLibraryConsistentDataTestIDOptionsCache.getForContext(ctx)
  if err != nil || decoded.testIDPattern == "" {
    return
  }
  pattern, compile := decoded.testIDPattern, ctx.compileUserPattern
  if strings.Contains(pattern, "{fileName}") {
    fileName := regexp.QuoteMeta(testingLibraryFileName(string(ctx.File.FileName())))
    pattern = strings.ReplaceAll(pattern, "{fileName}", fileName)
    // The cache of the configuration would keep one pattern for each file.
    compile = regexp.Compile
  }
  re, err := compile(pattern)
  if err != nil {
    return
  }
  forEachFileNode(ctx, shimast.KindJsxAttribute, func(node *shimast.Node) {
    attr := node.AsJsxAttribute()
    name := identifierText(attr.Name())
    if !decoded.attrs[name] || attr.Initializer == nil {
      return
    }
    value := stringLiteralText(attr.Initializer)
    if value == "" || re.MatchString(value) {
      return
    }
    ctx.Report(node, cmp.Or(decoded.customMessage, "`"+name+"` value \""+value+"\" does not match `"+pattern+"`."))
  })
}

type testingLibraryConsistentDataTestIDOptions struct {
  TestIDPattern   string          `json:"testIdPattern"`
  TestIDAttribute json.RawMessage `json:"testIdAttribute"`
  CustomMessage   string          `json:"customMessage"`
}

func (o testingLibraryConsistentDataTestIDOptions) testIDAttributes() map[string]bool {
  if len(o.TestIDAttribute) == 0 {
    return map[string]bool{"data-testid": true}
  }
  var single string
  if json.Unmarshal(o.TestIDAttribute, &single) == nil && single != "" {
    return map[string]bool{single: true}
  }
  var list []string
  attrs := map[string]bool{}
  if json.Unmarshal(o.TestIDAttribute, &list) == nil {
    for _, attr := range list {
      if attr != "" {
        attrs[attr] = true
      }
    }
  }
  if len(attrs) == 0 {
    attrs["data-testid"] = true
  }
  return attrs
}

// forEachWaitFor visits the callback body of each waitFor with the name that is
// called.
func (s *testingLibraryState) forEachWaitFor(visit func(name, body *shimast.Node)) {
  for _, node := range s.calls {
    if arguments := node.Arguments(); isCalleeNamed("waitFor")(s.callees[node]) && len(arguments) != 0 {
      if body := functionBody(arguments[0]); body != nil {
        visit(calledName(node), body)
      }
    }
  }
}

// calledName returns the name of the function that a call calls.
func calledName(call *shimast.Node) *shimast.Node {
  name := unwrapReferenceExpression(call.Expression())
  if name.Kind == shimast.KindPropertyAccessExpression {
    return name.Name()
  }
  return name
}

type testingLibraryQueryKind int

const (
  queryGet testingLibraryQueryKind = 1 << iota
  queryQuery
  queryAsync
  queryAny  = queryGet | queryQuery | queryAsync
  querySync = queryGet | queryQuery
)

// testingLibraryQueryKindOf returns the kind of the query at the path of a
// callee, or 0.
func testingLibraryQueryKindOf(callee []string) testingLibraryQueryKind {
  switch len(callee) {
  case 1:
  case 2:
    if callee[0] != "screen" && callee[0] != testingLibraryRendered && callee[0] != testingLibraryWithin {
      return 0
    }
  default:
    return 0
  }
  name := callee[len(callee)-1]
  switch {
  case strings.HasPrefix(name, "getBy"), strings.HasPrefix(name, "getAllBy"):
    return queryGet
  case strings.HasPrefix(name, "queryBy"), strings.HasPrefix(name, "queryAllBy"):
    return queryQuery
  case strings.HasPrefix(name, "findBy"), strings.HasPrefix(name, "findAllBy"):
    return queryAsync
  }
  return 0
}

func isQueryCallee(kinds testingLibraryQueryKind) calleeMatch {
  return func(callee []string) bool { return testingLibraryQueryKindOf(callee)&kinds != 0 }
}

// isCalleeNamed accepts an export of the library, however the file calls it.
func isCalleeNamed(name string) calleeMatch {
  return func(callee []string) bool { return len(callee) == 1 && callee[0] == name }
}

// isFireEventCallee accepts `fireEvent.click(element)` and
// `fireEvent(element, event)`.
func isFireEventCallee(callee []string) bool {
  return (len(callee) == 1 || len(callee) == 2) && callee[0] == "fireEvent"
}

func isUserEventCallee(callee []string) bool {
  return len(callee) == 2 && callee[1] != "setup" && (callee[0] == "userEvent" || callee[0] == testingLibraryUser)
}

func isAsyncUtilCallee(callee []string) bool {
  return len(callee) == 1 && (callee[0] == "waitFor" || callee[0] == "waitForElementToBeRemoved")
}

// isUpdatingCallee accepts what changes the document.
func isUpdatingCallee(callee []string) bool {
  return isCalleeNamed("render")(callee) || isFireEventCallee(callee) || isUserEventCallee(callee)
}

func isDebugCallee(callee []string) bool {
  switch len(callee) {
  case 1:
    return isDebugUtility(callee[0])
  case 2:
    return isDebugUtility(callee[1]) && (callee[0] == "screen" || callee[0] == testingLibraryRendered)
  }
  return false
}

// isResultOfStatement reports whether node alone makes a statement or the result
// of a function, so that nothing reads more of it there.
func isResultOfStatement(node *shimast.Node) bool {
  child, parent := outsideWrappers(node)
  if parent == nil {
    return false
  }
  switch parent.Kind {
  case shimast.KindExpressionStatement, shimast.KindReturnStatement:
    return true
  case shimast.KindArrowFunction:
    return parent.Body() == child
  }
  return false
}

func moduleExportNameText(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  if text := identifierText(node); text != "" {
    return text
  }
  return stringLiteralText(node)
}

func isTestingLibraryQueryName(name string) bool {
  return testingLibraryQueryKindOf([]string{name}) != 0
}

func isNodeAccessName(name string) bool {
  switch name {
  case "closest", "children", "childElementCount", "childNodes", "firstChild", "firstElementChild",
    "getElementsByClassName", "getElementsByTagName", "getElementsByTagNameNS", "lastChild", "lastElementChild",
    "nextSibling", "nextElementSibling", "parentElement", "parentNode", "previousSibling", "previousElementSibling",
    "querySelector", "querySelectorAll":
    return true
  }
  return false
}

// isNodeActionName accepts the methods of an element that act as a user would.
// `focus` and `blur` are the recommended way to move the focus.
func isNodeActionName(name string) bool {
  switch name {
  case "click", "select", "submit":
    return true
  }
  return false
}

// isUserEventEquivalent accepts the events that a method of userEvent sends.
func isUserEventEquivalent(event string) bool {
  switch event {
  case "click", "change", "dblClick", "input", "keyDown", "keyPress", "keyUp",
    "mouseDown", "mouseEnter", "mouseLeave", "mouseMove", "mouseOut", "mouseOver", "mouseUp", "paste",
    "pointerDown", "pointerEnter", "pointerLeave", "pointerMove", "pointerOut", "pointerOver", "pointerUp":
    return true
  }
  return false
}

func isDebugUtility(name string) bool {
  switch name {
  case "debug", "prettyDOM", "prettyFormat", "logDOM", "logRoles", "logTestingPlaygroundURL":
    return true
  }
  return false
}

type variableReadsKey struct{}

// variableReadsCollectCount counts the collections. A test requires one for each
// file, whatever the number of promises it keeps in variables.
var variableReadsCollectCount atomic.Int64

// variableReadsOf returns the places that read or write each variable of the
// file by its name.
func variableReadsOf(ctx *Context) map[*shadowBinding][]*shimast.Node {
  if cached, ok := ctx.fileValue(variableReadsKey{}); ok {
    return cached.(map[*shadowBinding][]*shimast.Node)
  }
  variableReadsCollectCount.Add(1)
  reads := map[*shadowBinding][]*shimast.Node{}
  forEachFileNode(ctx, shimast.KindIdentifier, func(node *shimast.Node) {
    if !isValueReference(node) {
      return
    }
    binding := lexicalScopesOf(ctx, node).bindingOf(node)
    if binding != nil && binding.declaration.Kind == shimast.KindVariableDeclaration {
      reads[binding] = append(reads[binding], node)
    }
  })
  ctx.setFileValue(variableReadsKey{}, reads)
  return reads
}

// isPromiseHandled reports whether the promise of node is awaited or returned,
// alone, through a Promise combinator or by way of the variable that keeps it.
func isPromiseHandled(ctx *Context, node *shimast.Node) bool {
  end, handled := promiseDestination(node)
  if handled || end.Parent == nil {
    return handled
  }
  var name *shimast.Node
  switch parent := end.Parent; parent.Kind {
  case shimast.KindVariableDeclaration:
    if parent.Initializer() == end {
      name = parent.Name()
    }
  case shimast.KindBinaryExpression:
    if binary := parent.AsBinaryExpression(); binary.Right == end && binary.OperatorToken.Kind == shimast.KindEqualsToken {
      name = unwrapReferenceExpression(binary.Left)
    }
  }
  if identifierText(name) == "" {
    return false
  }
  binding := lexicalScopesOf(ctx, node).bindingOf(name)
  return slices.ContainsFunc(variableReadsOf(ctx)[binding], func(reference *shimast.Node) bool {
    _, handled := promiseDestination(reference)
    return handled
  })
}

// promiseDestination follows the value of node through the expressions that pass
// it on. It returns the last of them and whether that one is awaited, returned
// or asserted by a matcher for promises.
func promiseDestination(node *shimast.Node) (*shimast.Node, bool) {
  for {
    child, parent := outsideWrappers(node)
    if parent == nil {
      return child, false
    }
    switch parent.Kind {
    case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
      before, name, _ := callChainStep(parent)
      if before != child {
        return child, false
      }
      if name == "then" && isCalleeOfCall(parent) {
        // The callback runs once the promise settles.
        return parent, true
      }
      if isPromiseMatcher(name) && isExpectCall(child) {
        // The assertion takes the promise over, as upstream has it.
        return parent, true
      }
    case shimast.KindCallExpression:
    case shimast.KindArrayLiteralExpression:
      if promiseCombinatorOf(parent) == nil {
        return child, false
      }
    case shimast.KindConditionalExpression:
      if parent.AsConditionalExpression().Condition == child {
        return child, false
      }
    case shimast.KindBinaryExpression:
      binary := parent.AsBinaryExpression()
      switch binary.OperatorToken.Kind {
      case shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
        // A promise on the left is truthy, so it is the value.
      case shimast.KindAmpersandAmpersandToken, shimast.KindCommaToken:
        if binary.Right != child {
          return child, false
        }
      default:
        return child, false
      }
    case shimast.KindAwaitExpression, shimast.KindReturnStatement:
      return child, true
    case shimast.KindArrowFunction:
      return child, parent.Body() == child
    default:
      return child, false
    }
    node = parent
  }
}

// isPromiseMatcher reports whether name is a member of an `expect` of Jest,
// jest-extended, Vitest or Jasmine that settles a promise.
func isPromiseMatcher(name string) bool {
  switch name {
  case "resolves", "rejects", "toResolve", "toReject",
    "toBeRejected", "toBeRejectedWith", "toBeRejectedWithError", "toBePending", "toBeResolved", "toBeResolvedTo":
    return true
  }
  return false
}

func isExpectCall(node *shimast.Node) bool {
  node = unwrapReferenceExpression(node)
  if node.Kind != shimast.KindCallExpression {
    return false
  }
  switch identifierText(node.Expression()) {
  case "expect", "expectAsync":
    return true
  }
  return false
}

// promiseCombinatorOf returns the call that gathers the promises of an array,
// as `Promise.all([first, second])`.
func promiseCombinatorOf(array *shimast.Node) *shimast.Node {
  child, parent := outsideWrappers(array)
  if parent == nil || parent.Kind != shimast.KindCallExpression {
    return nil
  }
  call := parent.AsCallExpression()
  if call.Arguments == nil || len(call.Arguments.Nodes) == 0 || call.Arguments.Nodes[0] != child {
    return nil
  }
  switch method, _ := promiseStaticMethod(call.Expression); method {
  case "all", "allSettled", "any", "race":
    return parent
  }
  return nil
}

func containsNode(node *shimast.Node, match func(*shimast.Node) bool) bool {
  if node == nil {
    return false
  }
  var search func(*shimast.Node) bool
  search = func(child *shimast.Node) bool {
    return child != nil && !isJSDocGraft(child) && (match(child) || child.ForEachChild(search))
  }
  return match(node) || node.ForEachChild(search)
}

func containsCall(node *shimast.Node, match func(*shimast.CallExpression) bool) bool {
  return containsNode(node, func(child *shimast.Node) bool {
    return child.Kind == shimast.KindCallExpression && match(child.AsCallExpression())
  })
}

func functionBody(node *shimast.Node) *shimast.Node {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return nil
  }
  switch node.Kind {
  case shimast.KindArrowFunction, shimast.KindFunctionExpression:
    return node.Body()
  }
  return nil
}

func isInsideLifecycleCallback(ctx *Context, node *shimast.Node) bool {
  for fn := nearestFunction(node); fn != nil; fn = nearestFunction(fn) {
    child, parent := outsideWrappers(fn)
    if parent == nil || parent.Kind != shimast.KindCallExpression || parent.Expression() == child {
      continue
    }
    if chain := testChainOf(ctx, unitTestTool, parent); len(chain) != 0 {
      switch chain[len(chain)-1] {
      case "beforeEach", "beforeAll", "afterEach", "afterAll":
        return true
      }
    }
  }
  return false
}

func regexLiteralHasGlobalFlag(file *shimast.SourceFile, node *shimast.Node) bool {
  text := nodeText(file, node)
  slash := strings.LastIndexByte(text, '/')
  return slash >= 0 && strings.Contains(text[slash+1:], "g")
}

// testingLibraryFileName returns what `{fileName}` stands for: the name of the
// file without its extensions, or that of its folder for an index file. The name
// of a route file such as `[id].tsx` is not known before it runs, so it is empty.
func testingLibraryFileName(fileName string) string {
  directory, base := path.Split(fileName)
  if strings.ContainsAny(base, "[]") {
    return ""
  }
  if dot := strings.IndexByte(base, '.'); dot > 0 {
    base = base[:dot]
  }
  if base == "index" {
    return path.Base(directory)
  }
  return base
}

func init() {
  Register(testingLibraryOptionsRule{
    testingLibraryRule: testingLibraryRule{name: "consistent-data-testid"},
  })
  for _, name := range []string{
    "await-async-events",
    "await-async-queries",
    "await-async-utils",
    "no-await-sync-events",
    "no-await-sync-queries",
    "no-container",
    "no-debugging-utils",
    "no-dom-import",
    "no-global-regexp-flag-in-query",
    "no-manual-cleanup",
    "no-node-access",
    "no-promise-in-fire-event",
    "no-render-in-lifecycle",
    "no-test-id-queries",
    "no-unnecessary-act",
    "no-wait-for-multiple-assertions",
    "no-wait-for-side-effects",
    "no-wait-for-snapshot",
    "prefer-explicit-assert",
    "prefer-find-by",
    "prefer-implicit-assert",
    "prefer-presence-queries",
    "prefer-query-by-disappearance",
    "prefer-query-matchers",
    "prefer-screen-queries",
    "prefer-user-event",
    "prefer-user-event-setup",
    "render-result-naming-convention",
  } {
    Register(testingLibraryRule{name: name})
  }
}
