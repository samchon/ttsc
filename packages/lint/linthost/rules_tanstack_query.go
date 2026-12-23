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

type tanstackImports struct {
  values     map[string]string
  namespaces map[string]bool
  imports    map[string]bool
}

func collectTanstackImports(ctx *Context) tanstackImports {
  return tanstackImportsFrom(ctx, isTanstackQueryModule)
}

// tanstackImportsFrom collects the names that the file imports from the modules
// that accepts holds for.
func tanstackImportsFrom(ctx *Context, accepts func(module string) bool) tanstackImports {
  imports := tanstackImports{
    values:     map[string]string{},
    namespaces: map[string]bool{},
    imports:    map[string]bool{},
  }
  forEachFileNode(ctx, shimast.KindImportDeclaration, func(node *shimast.Node) {
    decl := node.AsImportDeclaration()
    if decl == nil || decl.ImportClause == nil {
      return
    }
    clause := decl.ImportClause.AsImportClause()
    if clause == nil {
      return
    }
    if !accepts(stringLiteralText(decl.ModuleSpecifier)) {
      return
    }
    if name := identifierText(clause.Name()); name != "" {
      imports.values[name] = "default"
      imports.imports[name] = true
    }
    if clause.NamedBindings == nil {
      return
    }
    switch clause.NamedBindings.Kind {
    case shimast.KindNamedImports:
      named := clause.NamedBindings.AsNamedImports()
      if named == nil || named.Elements == nil {
        return
      }
      for _, specNode := range named.Elements.Nodes {
        spec := specNode.AsImportSpecifier()
        if spec == nil {
          continue
        }
        local := identifierText(spec.Name())
        if local == "" {
          continue
        }
        imported := local
        if spec.PropertyName != nil {
          imported = identifierText(spec.PropertyName)
        }
        imports.values[local] = imported
        imports.imports[local] = true
      }
    case shimast.KindNamespaceImport:
      ns := clause.NamedBindings.AsNamespaceImport()
      if ns != nil {
        if name := identifierText(ns.Name()); name != "" {
          imports.namespaces[name] = true
          imports.imports[name] = true
        }
      }
    }
  })
  return imports
}

// isTanstackQueryModule reports whether module is TanStack Query for one of the
// frameworks, such as `@tanstack/react-query`.
func isTanstackQueryModule(module string) bool {
  return strings.HasPrefix(module, "@tanstack/") && strings.HasSuffix(module, "-query")
}

func tanstackCalleeName(expr *shimast.Node, imports tanstackImports) string {
  expr = stripParens(expr)
  if name := identifierText(expr); name != "" {
    if imported := imports.values[name]; imported != "" {
      return imported
    }
    return ""
  }
  if expr == nil || expr.Kind != shimast.KindPropertyAccessExpression {
    return ""
  }
  access := expr.AsPropertyAccessExpression()
  if access == nil || access.Expression == nil {
    return ""
  }
  if ns := identifierText(access.Expression); ns != "" && imports.namespaces[ns] {
    return identifierText(access.Name())
  }
  return ""
}

func callTanstackName(call *shimast.CallExpression, imports tanstackImports) string {
  if call == nil {
    return ""
  }
  return tanstackCalleeName(call.Expression, imports)
}

func newTanstackName(expr *shimast.NewExpression, imports tanstackImports) string {
  if expr == nil {
    return ""
  }
  return tanstackCalleeName(expr.Expression, imports)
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
  node := stripParens(call.Arguments.Nodes[0])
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
  imports := collectTanstackImports(ctx)
  givesResult := func(call *shimast.CallExpression) bool {
    return isQueryHook(callTanstackName(call, imports)) || returnsQueryResult(ctx, call)
  }
  calls := map[string][]*shimast.CallExpression{}
  forEachFileNode(ctx, shimast.KindVariableDeclaration, func(node *shimast.Node) {
    init, name := stripParens(node.Initializer()), node.Name()
    if init == nil || init.Kind != shimast.KindCallExpression {
      return
    }
    call := init.AsCallExpression()
    switch {
    case name.Kind == shimast.KindIdentifier:
      calls[identifierText(name)] = append(calls[identifierText(name)], call)
    case isUseQueriesHook(callTanstackName(call, imports)):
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
    return slices.ContainsFunc(calls[identifierText(stripParens(expression))], givesResult)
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
  imports := tanstackImportsFrom(ctx, func(module string) bool { return module == "@tanstack/react-query" })
  forEachFileNode(ctx, shimast.KindNewExpression, func(node *shimast.Node) {
    expr := node.AsNewExpression()
    if expr == nil || newTanstackName(expr, imports) != "QueryClient" {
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
  imports := collectTanstackImports(ctx)
  callsHook := func(node *shimast.Node) bool {
    if node == nil || node.Kind != shimast.KindCallExpression {
      return false
    }
    call := node.AsCallExpression()
    name := callTanstackName(call, imports)
    return isQueryResultHook(name) &&
      (!isUseQueriesHook(name) || objectProperty(firstArgumentObject(call), "combine") == nil)
  }

  // A hook of the file that returns such a call hands its result on.
  wrappers := map[string]bool{}
  forEachFileNodeOf(ctx, []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindVariableDeclaration,
  }, func(node *shimast.Node) {
    fn, name := node, identifierText(node.Name())
    if node.Kind == shimast.KindVariableDeclaration {
      fn = stripParens(node.Initializer())
    }
    if customHookName.MatchString(name) && solidIsFunction(fn) && callsHook(onlyReturnedExpression(fn.Body())) {
      wrappers[name] = true
    }
  })

  tracked := map[string]bool{}
  forEachFileNode(ctx, shimast.KindVariableDeclaration, func(node *shimast.Node) {
    init, name := stripParens(node.Initializer()), node.Name()
    if init == nil || init.Kind != shimast.KindCallExpression ||
      !callsHook(init) && !wrappers[identifierText(stripParens(init.Expression()))] {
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
      if text := identifierText(name); text != "" {
        tracked[text] = true
      }
    }
  })

  react := tanstackImportsFrom(ctx, func(module string) bool { return module == "react" })
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    call := node.AsCallExpression()
    if call.Arguments == nil || len(call.Arguments.Nodes) < 2 || !isReactDepsHook(call.Expression, react) {
      return
    }
    deps := stripParens(call.Arguments.Nodes[1])
    if deps == nil || deps.Kind != shimast.KindArrayLiteralExpression {
      return
    }
    for _, element := range arrayElements(deps) {
      if tracked[identifierText(stripParens(element))] {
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

// isReactDepsHook reports whether expr names a React hook with a dependency
// array, by its own name, by the name the file imports it as, or as a member of
// React.
func isReactDepsHook(expr *shimast.Node, react tanstackImports) bool {
  expr = stripParens(expr)
  name := tanstackCalleeName(expr, react)
  if name == "" {
    name = identifierText(expr)
  }
  if expr.Kind == shimast.KindPropertyAccessExpression {
    if object := identifierText(expr.Expression()); object == "React" || react.values[object] == "default" {
      name = identifierText(expr.Name())
    }
  }
  return name == "useEffect" || name == "useCallback" || name == "useMemo"
}

func runInfiniteQueryPropertyOrder(ctx *Context, root *shimast.Node) {
  imports := collectTanstackImports(ctx)
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    call := node.AsCallExpression()
    name := callTanstackName(call, imports)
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
  imports := collectTanstackImports(ctx)
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    call := node.AsCallExpression()
    if callTanstackName(call, imports) != "useMutation" {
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
  // RTK Query has an option of the same name. The core and the companions of
  // TanStack Query, such as its persisters, take the options as well.
  library := tanstackImportsFrom(ctx, func(module string) bool {
    return strings.HasPrefix(module, "@tanstack/") && strings.Contains(module, "query")
  })
  if ctx.Checker == nil || len(library.imports) == 0 {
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

func isTanstackOptionsArgument(object *shimast.Node, imports tanstackImports) bool {
  if object == nil || object.Parent == nil {
    return false
  }
  if object.Parent.Kind != shimast.KindCallExpression {
    return false
  }
  call := object.Parent.AsCallExpression()
  if call == nil {
    return false
  }
  name := callTanstackName(call, imports)
  return isQueryHook(name) || name == "queryOptions" || name == "infiniteQueryOptions"
}

func isUndefinedLike(node *shimast.Node) bool {
  return node == nil || readsUndefined(node) || node.Kind == shimast.KindVoidExpression
}

func runPreferQueryOptions(ctx *Context, root *shimast.Node) {
  imports := collectTanstackImports(ctx)
  reportOptions := func(object *shimast.Node) {
    if objectProperty(object, "queryKey") != nil || objectProperty(object, "queryFn") != nil {
      ctx.Report(object, "Prefer extracting TanStack Query options with queryOptions().")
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
    name := callTanstackName(call, imports)
    if name == "" {
      name = tanstackClientMethod(ctx, call, imports)
    }
    argument := stripParens(call.Arguments.Nodes[0])
    switch name {
    case "useQuery", "useInfiniteQuery", "useSuspenseQuery", "useSuspenseInfiniteQuery",
      "usePrefetchQuery", "usePrefetchInfiniteQuery",
      "fetchQuery", "prefetchQuery", "fetchInfiniteQuery", "prefetchInfiniteQuery",
      "ensureQueryData", "ensureInfiniteQueryData":
      reportOptions(argument)
    case "useQueries", "useSuspenseQueries":
      for _, query := range tanstackListedQueries(objectPropertyValue(argument, "queries")) {
        reportOptions(stripParens(query))
      }
    case "getQueryData", "setQueryData", "getQueryState", "setQueryDefaults", "getQueryDefaults":
      reportKey(argument, argument)
    case "useIsFetching", "invalidateQueries", "cancelQueries", "refetchQueries", "removeQueries",
      "resetQueries", "isFetching", "getQueriesData", "setQueriesData":
      reportKey(argument, objectPropertyValue(argument, "queryKey"))
    }
  })
}

// tanstackClientMethod returns the method that a call reads from a query client,
// or "". A client comes from `useQueryClient()` or `new QueryClient()`, directly
// or through variables that keep their first value.
func tanstackClientMethod(ctx *Context, call *shimast.CallExpression, imports tanstackImports) string {
  callee := stripParens(call.Expression)
  if callee.Kind != shimast.KindPropertyAccessExpression {
    return ""
  }
  source := ""
  switch client := tracedValue(ctx, callee.Expression()); client.Kind {
  case shimast.KindCallExpression:
    source = callTanstackName(client.AsCallExpression(), imports)
  case shimast.KindNewExpression:
    source = newTanstackName(client.AsNewExpression(), imports)
  }
  if source != "useQueryClient" && source != "QueryClient" {
    return ""
  }
  return identifierText(callee.Name())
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

func runExhaustiveDeps(ctx *Context, root *shimast.Node) {
  imports := collectTanstackImports(ctx)
  forEachFileNode(ctx, shimast.KindObjectLiteralExpression, func(node *shimast.Node) {
    object := node.AsObjectLiteralExpression()
    if object == nil || !isTanstackOptionsArgument(node, imports) {
      return
    }
    queryKey := objectPropertyValue(node, "queryKey")
    queryFn := objectPropertyValue(node, "queryFn")
    if queryKey == nil || queryKey.Kind != shimast.KindArrayLiteralExpression || queryFn == nil {
      return
    }
    if queryFn.Kind != shimast.KindArrowFunction && queryFn.Kind != shimast.KindFunctionExpression {
      return
    }
    keyDeps := map[string]bool{}
    walkDescendants(queryKey, func(child *shimast.Node) {
      if isValueReference(child) {
        keyDeps[identifierText(child)] = true
      }
    })
    for _, read := range capturedReads(ctx, queryFn) {
      if dep := identifierText(read.reference); !keyDeps[dep] {
        ctx.Report(read.reference, fmt.Sprintf("TanStack Query queryKey is missing dependency `%s` used by queryFn.", dep))
      }
    }
  })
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
