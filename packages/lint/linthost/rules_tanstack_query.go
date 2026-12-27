package linthost

import (
  "fmt"
  "regexp"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type tanstackQueryRule struct {
  name  string
  typed bool
  run   func(*Context, *shimast.Node)
}

func (r tanstackQueryRule) Name() string           { return "tanstack-query/" + r.name }
func (r tanstackQueryRule) NeedsTypeChecker() bool { return r.typed }
func (r tanstackQueryRule) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (r tanstackQueryRule) Check(ctx *Context, node *shimast.Node) {
  if r.run != nil {
    r.run(ctx, node)
  }
}

// moduleMemberOf returns the name of the member that expression reads from a
// module that accepts holds for, or "". It follows the declaration of each name,
// so a parameter called like an import is not the import.
func moduleMemberOf(ctx *Context, expression *shimast.Node, accepts func(module string) bool) string {
  source := securityModulePathOf(ctx, expression)
  if source == nil || len(source.path) != 1 || !accepts(source.module) {
    return ""
  }
  return source.path[0]
}

// isTanstackQueryModule reports whether module is TanStack Query for one of the
// frameworks, such as `@tanstack/react-query`.
func isTanstackQueryModule(module string) bool {
  return strings.HasPrefix(module, "@tanstack/") && strings.HasSuffix(module, "-query")
}

// tanstackName returns the function of TanStack Query that callee reads, or "".
func tanstackName(ctx *Context, callee *shimast.Node) string {
  return moduleMemberOf(ctx, callee, isTanstackQueryModule)
}

func isQueryResultHook(name string) bool {
  switch name {
  case "useQuery",
    "useQueries",
    "useInfiniteQuery",
    "useSuspenseQuery",
    "useSuspenseQueries",
    "useSuspenseInfiniteQuery",
    "useMutation":
    return true
  }
  return false
}

func isQueryHook(name string) bool {
  switch name {
  case "useQuery",
    "useQueries",
    "useInfiniteQuery",
    "useSuspenseQuery",
    "useSuspenseQueries",
    "useSuspenseInfiniteQuery":
    return true
  }
  return false
}

func isUseQueriesHook(name string) bool {
  return name == "useQueries" || name == "useSuspenseQueries"
}

func firstArgumentObject(call *shimast.CallExpression) *shimast.Node {
  if call == nil || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return nil
  }
  node := unwrapReferenceExpression(call.Arguments.Nodes[0])
  if node == nil || node.Kind != shimast.KindObjectLiteralExpression {
    return nil
  }
  return node
}

func arrayElements(node *shimast.Node) []*shimast.Node {
  if node == nil {
    return nil
  }
  if node.Kind != shimast.KindArrayLiteralExpression {
    return nil
  }
  arr := node.AsArrayLiteralExpression()
  if arr == nil || arr.Elements == nil {
    return nil
  }
  return arr.Elements.Nodes
}

// isObjectRestPattern reports whether name is an object pattern with a rest of
// its own. A rest deeper in it reads one member of the object alone.
func isObjectRestPattern(name *shimast.Node) bool {
  return name != nil && name.Kind == shimast.KindObjectBindingPattern &&
    slices.ContainsFunc(name.AsBindingPattern().Elements.Nodes, func(element *shimast.Node) bool {
      return element.AsBindingElement().DotDotDotToken != nil
    })
}

func runNoRestDestructuring(ctx *Context, root *shimast.Node) {
  const message = "Object rest destructuring on a TanStack Query result observes all result changes."
  givesResult := func(call *shimast.CallExpression) bool {
    return isQueryHook(tanstackName(ctx, call.Expression)) || returnsQueryResult(ctx, call)
  }
  calls := map[*shadowBinding][]*shimast.CallExpression{}
  forEachFileNode(ctx, shimast.KindVariableDeclaration, func(node *shimast.Node) {
    init, name := unwrapReferenceExpression(node.Initializer()), node.Name()
    if init == nil || init.Kind != shimast.KindCallExpression {
      return
    }
    call := init.AsCallExpression()
    switch {
    case name.Kind == shimast.KindIdentifier:
      if binding := lexicalScopesOf(ctx, name).bindingOf(name); binding != nil {
        calls[binding] = append(calls[binding], call)
      }
    case isUseQueriesHook(tanstackName(ctx, call.Expression)):
      // The result is a list of results.
      if name.Kind == shimast.KindArrayBindingPattern {
        for _, element := range name.AsBindingPattern().Elements.Nodes {
          if isObjectRestPattern(element.Name()) {
            ctx.Report(element.Name(), message)
          }
        }
      }
    case isObjectRestPattern(name) && givesResult(call):
      ctx.Report(name, message)
    }
  })

  holdsResult := func(expression *shimast.Node) bool {
    name := unwrapReferenceExpression(expression)
    if identifierText(name) == "" {
      return false
    }
    binding := lexicalScopesOf(ctx, name).bindingOf(name)
    return binding != nil && slices.ContainsFunc(calls[binding], givesResult)
  }
  forEachFileNodeOf(ctx, []shimast.Kind{
    shimast.KindVariableDeclaration,
    shimast.KindSpreadAssignment,
    shimast.KindSpreadElement,
  }, func(node *shimast.Node) {
    if node.Kind == shimast.KindVariableDeclaration {
      if isObjectRestPattern(node.Name()) && holdsResult(node.Initializer()) {
        ctx.Report(node.Name(), message)
      }
    } else if holdsResult(node.Expression()) {
      ctx.Report(node, "Spreading a TanStack Query result observes all result changes.")
    }
  })
}

// queryResultTypes are the names of the types that the query hooks return.
var queryResultTypes = []string{
  "UseBaseQueryResult",
  "UseQueryResult",
  "UseSuspenseQueryResult",
  "DefinedUseQueryResult",
  "UseInfiniteQueryResult",
  "UseSuspenseInfiniteQueryResult",
  "DefinedUseInfiniteQueryResult",
  "QueryObserverResult",
  "InfiniteQueryObserverResult",
}

// returnsQueryResult reports whether the declared type of a called function, such
// as a hook that wraps useQuery, returns a query result.
func returnsQueryResult(ctx *Context, call *shimast.CallExpression) bool {
  if ctx.Checker == nil {
    return false
  }
  signatures := ctx.Checker.GetSignaturesOfType(ctx.Checker.GetTypeAtLocation(call.Expression), shimchecker.SignatureKindCall)
  return slices.ContainsFunc(signatures, func(signature *shimchecker.Signature) bool {
    return isQueryResultType(ctx.Checker.GetReturnTypeOfSignature(signature))
  })
}

func isQueryResultType(t *shimchecker.Type) bool {
  if t == nil {
    return false
  }
  for _, symbol := range []*shimast.Symbol{shimchecker.Type_getTypeNameSymbol(t), t.Symbol()} {
    if symbol != nil && slices.Contains(queryResultTypes, shimast.SymbolNameOf(symbol)) {
      return true
    }
  }
  return t.Flags()&shimchecker.TypeFlagsUnion != 0 && slices.ContainsFunc(t.Types(), isQueryResultType)
}

func runStableQueryClient(ctx *Context, root *shimast.Node) {
  isReactQuery := func(module string) bool { return module == "@tanstack/react-query" }
  forEachFileNode(ctx, shimast.KindNewExpression, func(node *shimast.Node) {
    if moduleMemberOf(ctx, node.Expression(), isReactQuery) != "QueryClient" {
      return
    }
    fn := nearestFunction(node)
    if fn == nil || hasAsyncModifier(fn) {
      return
    }
    if name := functionLikeName(fn); !isReactComponentOrHookName(name) {
      return
    }
    ctx.Report(node, "QueryClient is not stable inside this component or hook. Move it outside or initialize it with useState.")
  })
}

func nearestFunction(node *shimast.Node) *shimast.Node {
  for cur := node.Parent; cur != nil; cur = cur.Parent {
    if isFunctionLikeKind(cur) {
      return cur
    }
  }
  return nil
}

// functionLikeName returns the name of the variable that holds a function, or
// else the function's own.
func functionLikeName(node *shimast.Node) string {
  if _, parent := outsideWrappers(node); parent != nil && parent.Kind == shimast.KindVariableDeclaration {
    if name := identifierText(parent.Name()); name != "" {
      return name
    }
  }
  switch node.Kind {
  case shimast.KindFunctionDeclaration, shimast.KindFunctionExpression:
    return identifierText(node.Name())
  }
  return ""
}

func isReactComponentOrHookName(name string) bool {
  return strings.HasPrefix(name, "use") || name != "" && name[0] >= 'A' && name[0] <= 'Z'
}

func runNoUnstableDeps(ctx *Context, root *shimast.Node) {
  // bindingOf returns the declaration behind an expression that is a name, or nil.
  bindingOf := func(node *shimast.Node) *shadowBinding {
    node = unwrapReferenceExpression(node)
    if identifierText(node) == "" {
      return nil
    }
    return lexicalScopesOf(ctx, node).bindingOf(node)
  }
  callsHook := func(node *shimast.Node) bool {
    node = unwrapReferenceExpression(node)
    if node == nil || node.Kind != shimast.KindCallExpression {
      return false
    }
    call := node.AsCallExpression()
    name := tanstackName(ctx, call.Expression)
    return isQueryResultHook(name) &&
      (!isUseQueriesHook(name) || objectProperty(firstArgumentObject(call), "combine") == nil)
  }

  // A hook of the file that returns such a call hands its result on.
  wrappers := map[*shadowBinding]bool{}
  forEachFileNodeOf(ctx, []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindVariableDeclaration,
  }, func(node *shimast.Node) {
    fn := node
    if node.Kind == shimast.KindVariableDeclaration {
      fn = unwrapReferenceExpression(node.Initializer())
    }
    if customHookName.MatchString(identifierText(node.Name())) && solidIsFunction(fn) && callsHook(onlyReturnedExpression(fn.Body())) {
      wrappers[bindingOf(node.Name())] = true
    }
  })
  callsWrapper := func(call *shimast.Node) bool {
    callee := bindingOf(call.Expression())
    return callee != nil && wrappers[callee]
  }

  tracked := map[*shadowBinding]bool{}
  forEachFileNode(ctx, shimast.KindVariableDeclaration, func(node *shimast.Node) {
    init, name := unwrapReferenceExpression(node.Initializer()), node.Name()
    if init == nil || init.Kind != shimast.KindCallExpression || !callsHook(init) && !callsWrapper(init) {
      return
    }
    names := []*shimast.Node{name}
    if name.Kind == shimast.KindArrayBindingPattern {
      names = names[:0]
      for _, element := range name.AsBindingPattern().Elements.Nodes {
        names = append(names, element.Name())
      }
    }
    for _, name := range names {
      if binding := bindingOf(name); binding != nil {
        tracked[binding] = true
      }
    }
  })
  if len(tracked) == 0 {
    return
  }

  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    call := node.AsCallExpression()
    if call.Arguments == nil || len(call.Arguments.Nodes) < 2 || !isReactDepsHook(ctx, call.Expression) {
      return
    }
    for _, element := range arrayElements(unwrapReferenceExpression(call.Arguments.Nodes[1])) {
      if binding := bindingOf(element); binding != nil && tracked[binding] {
        ctx.Report(element, "TanStack Query hook results are not referentially stable. Destructure the result before using it in a dependency array.")
      }
    }
  })
}

// customHookName matches the name of a hook.
var customHookName = regexp.MustCompile(`^use[A-Z0-9]`)

// onlyReturnedExpression returns the expression that a function body gives, or
// nil for a block with no return statement of its own or with several.
func onlyReturnedExpression(body *shimast.Node) *shimast.Node {
  if body == nil || body.Kind != shimast.KindBlock {
    return stripParens(body)
  }
  var returned *shimast.Node
  for _, stmt := range body.Statements() {
    if stmt.Kind != shimast.KindReturnStatement {
      continue
    }
    if returned != nil {
      return nil
    }
    returned = stmt
  }
  if returned == nil {
    return nil
  }
  return stripParens(returned.Expression())
}

// isReactDepsHook reports whether callee names a React hook with a dependency
// array, by its own name, by the name the file imports it as, or as a member of
// React.
func isReactDepsHook(ctx *Context, callee *shimast.Node) bool {
  name := moduleMemberOf(ctx, callee, func(module string) bool { return module == "react" })
  if name == "" {
    chain := callChain(callee)
    if len(chain) == 2 && chain[0] == "React" {
      chain = chain[1:]
    }
    if len(chain) != 1 {
      return false
    }
    name = chain[0]
  }
  return name == "useEffect" || name == "useCallback" || name == "useMemo"
}

func runInfiniteQueryPropertyOrder(ctx *Context, root *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    call := node.AsCallExpression()
    name := tanstackName(ctx, call.Expression)
    if name != "infiniteQueryOptions" && name != "useInfiniteQuery" && name != "useSuspenseInfiniteQuery" {
      return
    }
    object := firstArgumentObject(call)
    for _, late := range propertiesBefore(object, "queryFn", "getPreviousPageParam", "getNextPageParam") {
      ctx.Report(objectProperty(object, late), "`queryFn` must be declared before `"+late+"` in infinite query options.")
    }
  })
}

func runMutationPropertyOrder(ctx *Context, root *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    call := node.AsCallExpression()
    if tanstackName(ctx, call.Expression) != "useMutation" {
      return
    }
    object := firstArgumentObject(call)
    for _, late := range propertiesBefore(object, "onMutate", "onError", "onSettled") {
      ctx.Report(objectProperty(object, late), "`onMutate` must be declared before `"+late+"` in mutation options.")
    }
  })
}

// propertiesBefore returns those of the keys that object declares before the
// property first.
func propertiesBefore(object *shimast.Node, first string, keys ...string) []string {
  leader := objectProperty(object, first)
  if leader == nil {
    return nil
  }
  return slices.DeleteFunc(keys, func(key string) bool {
    property := objectProperty(object, key)
    return property == nil || property.Pos() > leader.Pos()
  })
}

func runNoVoidQueryFn(ctx *Context, root *shimast.Node) {
  if ctx.Checker == nil || !importsTanstackQuery(ctx) {
    return
  }
  forEachFileNodeOf(ctx, []shimast.Kind{
    shimast.KindPropertyAssignment,
    shimast.KindShorthandPropertyAssignment,
    shimast.KindMethodDeclaration,
  }, func(node *shimast.Node) {
    if node.Parent.Kind != shimast.KindObjectLiteralExpression || !namesKey(node.Name(), "queryFn") {
      return
    }
    queryFn := node
    switch node.Kind {
    case shimast.KindPropertyAssignment:
      queryFn = stripParens(node.Initializer())
    case shimast.KindShorthandPropertyAssignment:
      queryFn = node.Name()
    }
    signatures := ctx.Checker.GetSignaturesOfType(ctx.Checker.GetTypeAtLocation(queryFn), shimchecker.SignatureKindCall)
    if len(signatures) != 0 && mayResolveToNothing(ctx.Checker, ctx.Checker.GetReturnTypeOfSignature(signatures[0]), map[*shimchecker.Type]bool{}) {
      ctx.Report(queryFn, "TanStack Query queryFn must return a value.")
    }
  })
}

// importsTanstackQuery reports whether the file imports a name of TanStack Query,
// its core or a companion such as a persister. They all take the same options,
// and RTK Query has one of the same name.
func importsTanstackQuery(ctx *Context) bool {
  found := false
  forEachFileNode(ctx, shimast.KindImportDeclaration, func(node *shimast.Node) {
    decl := node.AsImportDeclaration()
    module := stringLiteralText(decl.ModuleSpecifier)
    found = found || decl.ImportClause != nil && strings.HasPrefix(module, "@tanstack/") && strings.Contains(module, "query")
  })
  return found
}

// mayResolveToNothing reports whether awaiting a value of t can give `void` or
// `undefined`. A type may promise itself, so seen holds those already opened.
func mayResolveToNothing(checker *shimchecker.Checker, t *shimchecker.Type, seen map[*shimchecker.Type]bool) bool {
  return slices.ContainsFunc(promiseUnionParts(t), func(part *shimchecker.Type) bool {
    if seen[part] {
      return false
    }
    seen[part] = true
    if promised := checker.GetPromisedTypeOfPromise(part); promised != nil {
      return mayResolveToNothing(checker, promised, seen)
    }
    return part.Flags()&(shimchecker.TypeFlagsVoid|shimchecker.TypeFlagsUndefined) != 0
  })
}

func isUndefinedLike(node *shimast.Node) bool {
  return node == nil || readsUndefined(node) || node.Kind == shimast.KindVoidExpression
}

func runPreferQueryOptions(ctx *Context, root *shimast.Node) {
  reportOptions := func(options *shimast.Node) {
    object := unwrapReferenceExpression(options)
    if objectProperty(object, "queryKey") != nil || objectProperty(object, "queryFn") != nil {
      ctx.Report(options, "Prefer extracting TanStack Query options with queryOptions().")
    }
  }
  reportKey := func(argument, key *shimast.Node) {
    if key = unwrapReferenceExpression(key); key != nil && key.Kind == shimast.KindArrayLiteralExpression {
      ctx.Report(argument, "Prefer the queryKey of a queryOptions() result over one written again.")
    }
  }
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    call := node.AsCallExpression()
    if call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
      return
    }
    name := tanstackName(ctx, call.Expression)
    if name == "" {
      name = tanstackClientMethod(ctx, call)
    }
    argument := stripParens(call.Arguments.Nodes[0])
    switch name {
    case "useQuery", "useInfiniteQuery", "useSuspenseQuery", "useSuspenseInfiniteQuery",
      "usePrefetchQuery", "usePrefetchInfiniteQuery",
      "fetchQuery", "prefetchQuery", "fetchInfiniteQuery", "prefetchInfiniteQuery",
      "ensureQueryData", "ensureInfiniteQueryData":
      reportOptions(argument)
    case "useQueries", "useSuspenseQueries":
      for _, query := range tanstackListedQueries(objectPropertyValue(firstArgumentObject(call), "queries")) {
        reportOptions(stripParens(query))
      }
    case "getQueryData", "setQueryData", "getQueryState", "setQueryDefaults", "getQueryDefaults":
      reportKey(argument, argument)
    case "useIsFetching", "invalidateQueries", "cancelQueries", "refetchQueries", "removeQueries",
      "resetQueries", "isFetching", "getQueriesData", "setQueriesData":
      reportKey(argument, objectPropertyValue(firstArgumentObject(call), "queryKey"))
    }
  })
}

// tanstackClientMethod returns the method that a call reads from a query client,
// or "". A client comes from `useQueryClient()` or `new QueryClient()`, directly
// or through variables that keep their first value.
func tanstackClientMethod(ctx *Context, call *shimast.CallExpression) string {
  object, method, member := callChainStep(unwrapReferenceExpression(call.Expression))
  if !member {
    return ""
  }
  source := ""
  switch client := tracedValue(ctx, object); client.Kind {
  case shimast.KindCallExpression, shimast.KindNewExpression:
    source = tanstackName(ctx, client.Expression())
  }
  if source != "useQueryClient" && source != "QueryClient" {
    return ""
  }
  return method
}

// tanstackListedQueries returns the elements of a `queries` list, or the objects
// that the callback of a `.map()` makes for it.
func tanstackListedQueries(list *shimast.Node) []*shimast.Node {
  list = unwrapReferenceExpression(list)
  if list == nil {
    return nil
  }
  switch list.Kind {
  case shimast.KindArrayLiteralExpression:
    return list.AsArrayLiteralExpression().Elements.Nodes
  case shimast.KindCallExpression:
    call := list.AsCallExpression()
    if solidCallPropertyName(call, "map") && call.Arguments != nil && len(call.Arguments.Nodes) != 0 {
      if mapper := stripParens(call.Arguments.Nodes[0]); solidIsFunction(mapper) {
        return returnedObjects(mapper.Body())
      }
    }
  }
  return nil
}

// returnedObjects returns the object literals that a function body, or an
// expression in it, can give.
func returnedObjects(node *shimast.Node) []*shimast.Node {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return nil
  }
  switch node.Kind {
  case shimast.KindObjectLiteralExpression:
    return []*shimast.Node{node}
  case shimast.KindBlock:
    var objects []*shimast.Node
    for _, stmt := range node.Statements() {
      if stmt.Kind == shimast.KindReturnStatement {
        objects = append(objects, returnedObjects(stmt.Expression())...)
      }
    }
    return objects
  case shimast.KindConditionalExpression:
    conditional := node.AsConditionalExpression()
    return append(returnedObjects(conditional.WhenTrue), returnedObjects(conditional.WhenFalse)...)
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    switch binary.OperatorToken.Kind {
    case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken, shimast.KindCommaToken:
      return append(returnedObjects(binary.Left), returnedObjects(binary.Right)...)
    }
  }
  return nil
}

// runExhaustiveDeps reads every object with a key and a query function. No other
// library has options with both names, and the object can stand in a variable, a
// list of queries or a call of a query client.
//
// A member in the key covers itself and what lies below it, so `[o.id]` hides no
// read of `o.name` or of `o`. An object that is missing stands for its members.
func runExhaustiveDeps(ctx *Context, root *shimast.Node) {
  forEachFileNode(ctx, shimast.KindObjectLiteralExpression, func(node *shimast.Node) {
    functions := tanstackQueryFunctions(objectProperty(node, "queryFn"))
    if len(functions) == 0 {
      return
    }
    queryKey := tanstackQueryKey(ctx, objectProperty(node, "queryKey"))
    if queryKey == nil || queryKey.Kind != shimast.KindArrayLiteralExpression {
      return
    }
    listed := map[*shadowBinding][][]string{}
    walkDescendants(queryKey, func(child *shimast.Node) {
      if isValueReference(child) {
        binding := lexicalScopesOf(ctx, child).bindingOf(child)
        for _, path := range reactReadPaths(child, "") {
          listed[binding] = append(listed[binding], path.parts[:path.named])
        }
      }
    })
    type dependency struct {
      capturedRead
      path []string
    }
    var missing []dependency
    named := map[*shadowBinding][][]string{}
    for _, function := range functions {
      for _, read := range allCapturedReads(ctx, function) {
        if isCodeOfQueryFunction(read.reference) {
          continue
        }
        for _, path := range reactReadPaths(read.reference, "") {
          if !reactPathCovered(listed[read.binding], path.parts) && !reactPathCovered(named[read.binding], path.parts) {
            named[read.binding] = append(named[read.binding], path.parts)
            missing = append(missing, dependency{read, path.parts})
          }
        }
      }
    }
    for _, dependency := range missing {
      // A later read may have named an object of this path.
      above := dependency.path[:len(dependency.path)-1]
      if !reactPathCovered(named[dependency.binding], above) {
        ctx.Report(dependency.reference, fmt.Sprintf("TanStack Query queryKey is missing dependency `%s` used by queryFn.", strings.Join(dependency.path, ".")))
      }
    }
  })
}

// isCodeOfQueryFunction reports whether a query function runs what the name
// stands for: `load(id)`, `client.get(id)`, `new Client()` or `e instanceof E`.
// A key holds data, and no function or client has a place in it.
func isCodeOfQueryFunction(reference *shimast.Node) bool {
  node, parent := outsideWrappers(reference)
  switch parent.Kind {
  case shimast.KindNewExpression:
    return parent.Expression() == node
  case shimast.KindBinaryExpression:
    operation := parent.AsBinaryExpression()
    return operation.OperatorToken.Kind == shimast.KindInstanceOfKeyword && operation.Right == node
  }
  for {
    member, ok := referenceMemberParts(parent)
    if !ok || member.object != node {
      return parent.Kind == shimast.KindCallExpression && parent.Expression() == node
    }
    node, parent = outsideWrappers(parent)
  }
}

// tanstackQueryFunctions returns the functions that the property `queryFn` spells:
// a method, its value or the branches of a condition beside `skipToken`.
func tanstackQueryFunctions(node *shimast.Node) []*shimast.Node {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return nil
  }
  switch node.Kind {
  case shimast.KindPropertyAssignment:
    return tanstackQueryFunctions(node.Initializer())
  case shimast.KindMethodDeclaration, shimast.KindArrowFunction, shimast.KindFunctionExpression:
    return []*shimast.Node{node}
  case shimast.KindConditionalExpression:
    conditional := node.AsConditionalExpression()
    return append(tanstackQueryFunctions(conditional.WhenTrue), tanstackQueryFunctions(conditional.WhenFalse)...)
  }
  return nil
}

// tanstackQueryKey returns the value behind the property `queryKey`, or nil.
func tanstackQueryKey(ctx *Context, property *shimast.Node) *shimast.Node {
  if property == nil {
    return nil
  }
  switch property.Kind {
  case shimast.KindPropertyAssignment:
    return tracedValue(ctx, property.Initializer())
  case shimast.KindShorthandPropertyAssignment:
    return tracedValue(ctx, property.Name())
  }
  return nil
}

func init() {
  Register(tanstackQueryRule{name: "exhaustive-deps", run: runExhaustiveDeps})
  Register(tanstackQueryRule{name: "stable-query-client", run: runStableQueryClient})
  Register(tanstackQueryRule{name: "no-rest-destructuring", typed: true, run: runNoRestDestructuring})
  Register(tanstackQueryRule{name: "no-unstable-deps", run: runNoUnstableDeps})
  Register(tanstackQueryRule{name: "infinite-query-property-order", run: runInfiniteQueryPropertyOrder})
  Register(tanstackQueryRule{name: "mutation-property-order", run: runMutationPropertyOrder})
  Register(tanstackQueryRule{name: "no-void-query-fn", typed: true, run: runNoVoidQueryFn})
  Register(tanstackQueryRule{name: "prefer-query-options", run: runPreferQueryOptions})
}
