// What a name or an expression reads from which module, and which names an import
// or an export brings. The scopes of the file tell which declaration a name has.
package linthost

import (
  "slices"
  "strings"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// modulePath names a member of a module: `promises.readFile` of `fs`.
// An empty path is the module itself.
type modulePath struct {
  module string
  path   []string
}

// bindingFactsKey keeps the bindingFacts of a file in its memo.
type bindingFactsKey struct{}

// bindingFacts is what the rules learned about the bindings of a file. Each
// binding is judged once, however many calls read it.
type bindingFacts struct {
  modules map[*lexicalBinding]*modulePath
  written map[*lexicalBinding]bool
}

// writtenCollectCount counts the searches for the written bindings of a
// file. A test requires one for each file.
var writtenCollectCount atomic.Int64

func bindingFactsOf(ctx *Context) *bindingFacts {
  if cached, ok := ctx.fileValue(bindingFactsKey{}); ok {
    return cached.(*bindingFacts)
  }
  facts := &bindingFacts{modules: map[*lexicalBinding]*modulePath{}}
  ctx.setFileValue(bindingFactsKey{}, facts)
  return facts
}

// writes reports whether the file gives binding another value after its
// declaration.
func (facts *bindingFacts) writes(ctx *Context, binding *lexicalBinding) bool {
  if facts.written == nil {
    facts.written = writtenBindings(ctx)
  }
  return facts.written[binding]
}

// writtenBindings returns the bindings the file writes to after their
// declaration, with those that a second `var` declares again.
func writtenBindings(ctx *Context) map[*lexicalBinding]bool {
  writtenCollectCount.Add(1)
  written := map[*lexicalBinding]bool{}
  forEachFileNodeOf(ctx, writeKinds, func(node *shimast.Node) {
    for _, target := range writeTargetIdentifiers(node) {
      if binding := lexicalScopesOf(ctx, target).bindingOf(target); binding != nil {
        written[binding] = true
      }
    }
  })
  forEachFileNode(ctx, shimast.KindVariableDeclaration, func(node *shimast.Node) {
    for _, name := range bindingIdentifierNodes(node.AsVariableDeclaration().Name()) {
      if binding := lexicalScopesOf(ctx, name).bindingOf(name); binding != nil && binding.name != name {
        written[binding] = true
      }
    }
  })
  return written
}

// modulePathOf returns the member of a module that node reads through
// an import, a require, `process.getBuiltinModule`, the variables that hold them
// and their members, or nil.
// It follows the declaration of each name, as eslint-plugin-security does.
func modulePathOf(ctx *Context, node *shimast.Node) *modulePath {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return nil
  }
  if node.Kind == shimast.KindIdentifier {
    return modulePathOfBinding(ctx, lexicalScopesOf(ctx, node).bindingOf(node))
  }
  if module, ok := requireExpressionModule(node); ok {
    return &modulePath{module: module}
  }
  if node.Kind == shimast.KindCallExpression {
    if arguments := node.Arguments(); len(arguments) == 1 && readsGetBuiltinModule(ctx, node) {
      if module := stringLiteralText(arguments[0]); module != "" {
        return &modulePath{module: module}
      }
    }
    return nil
  }
  member, ok := referenceMemberParts(node)
  if !ok || member.staticKey == nil || member.private {
    return nil
  }
  return modulePathOf(ctx, member.object).member(*member.staticKey)
}

// member returns the path of a member of path. The default export of a CommonJS
// module is the module.
func (path *modulePath) member(names ...string) *modulePath {
  if path == nil {
    return nil
  }
  next := &modulePath{module: path.module, path: slices.Clone(path.path)}
  for _, name := range names {
    if name != "default" {
      next.path = append(next.path, name)
    }
  }
  return next
}

func modulePathOfBinding(ctx *Context, binding *lexicalBinding) *modulePath {
  if binding == nil {
    return nil
  }
  facts := bindingFactsOf(ctx)
  if known, ok := facts.modules[binding]; ok {
    return known
  }
  // A declaration that reads itself finds no module.
  facts.modules[binding] = nil
  var found *modulePath
  switch declaration := binding.declaration; declaration.Kind {
  case shimast.KindVariableDeclaration:
    if names, ok := destructuredNames(binding.name, declaration); ok {
      found = modulePathOf(ctx, declaration.AsVariableDeclaration().Initializer).member(names...)
    }
  case shimast.KindImportClause, shimast.KindNamespaceImport:
    found = importedModulePath(declaration)
  case shimast.KindImportSpecifier:
    found = importedModulePath(declaration).member(takenName(declaration))
  case shimast.KindImportEqualsDeclaration:
    if reference := declaration.AsImportEqualsDeclaration().ModuleReference; reference != nil &&
      reference.Kind == shimast.KindExternalModuleReference {
      found = &modulePath{module: stringLiteralText(reference.AsExternalModuleReference().Expression)}
    }
  }
  facts.modules[binding] = found
  return found
}

// importedModulePath returns the module of the import declaration around node.
func importedModulePath(node *shimast.Node) *modulePath {
  for node.Kind != shimast.KindImportDeclaration {
    node = node.Parent
  }
  return &modulePath{module: stringLiteralText(node.AsImportDeclaration().ModuleSpecifier)}
}

// destructuredNames returns the property names from the initializer of
// declaration down to name, and false when a pattern hides one.
func destructuredNames(name, declaration *shimast.Node) ([]string, bool) {
  var names []string
  for node := name.Parent; node != declaration; node = node.Parent {
    if node == nil || node.Kind == shimast.KindArrayBindingPattern {
      return nil, false
    }
    if node.Kind != shimast.KindBindingElement {
      continue
    }
    element := node.AsBindingElement()
    if element.DotDotDotToken != nil {
      continue
    }
    key := element.PropertyName
    if key == nil {
      key = element.Name()
    }
    if key.Kind != shimast.KindIdentifier && key.Kind != shimast.KindStringLiteral {
      return nil, false
    }
    names = append(names, shimast.NodeText(key))
  }
  slices.Reverse(names)
  return names, true
}

func requireCallModule(call *shimast.CallExpression) (string, bool) {
  if call == nil || !readsRequire(call.Expression) || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return "", false
  }
  module := stringLiteralText(call.Arguments.Nodes[0])
  return module, module != ""
}

func requireExpressionModule(node *shimast.Node) (string, bool) {
  node = stripParens(node)
  if node == nil || node.Kind != shimast.KindCallExpression {
    return "", false
  }
  return requireCallModule(node.AsCallExpression())
}

// readsGetBuiltinModule reports whether call is `process.getBuiltinModule(…)`.
func readsGetBuiltinModule(ctx *Context, call *shimast.Node) bool {
  callee := stripParens(call.Expression())
  receiver, method, ok := propertyAccessParts(callee)
  return ok && method == "getBuiltinModule" && !hasQuestionDot(call) && !hasQuestionDot(callee) && readsProcess(ctx, receiver)
}

// importedName is a name that an import or a re-export takes from its module:
// `default`, `*` for all of them, or the name that the module exports. A name
// without a node of its own has a range.
type importedName struct {
  name string
  // local is the name that an import binds. A re-export binds none.
  local    *shimast.Node
  node     *shimast.Node
  pos      int
  end      int
  typeOnly bool
}

// report reports message at the place of the name.
func (imported importedName) report(ctx *Context, message string) {
  if imported.node != nil {
    ctx.Report(imported.node, message)
    return
  }
  ctx.ReportRange(imported.pos, imported.end, message)
}

// takenName returns the name that an import or export specifier takes from its
// module, which `a`, `"a"` and `a as b` spell.
func takenName(specifier *shimast.Node) string {
  return moduleExportNameText(specifier.PropertyNameOrName())
}

// unquotedTakenName is takenName without the names in quotes, for which it
// returns "". Upstream leaves them out of `unicorn/import-style` and
// `unicorn/consistent-assert`.
func unquotedTakenName(specifier *shimast.Node) string {
  return identifierText(specifier.PropertyNameOrName())
}

// importedNamesOf returns the names that an import declaration takes, and
// whether it takes types alone. An import for its effects takes none.
func importedNamesOf(declaration *shimast.ImportDeclaration) ([]importedName, bool) {
  if declaration.ImportClause == nil {
    return nil, false
  }
  clauseNode := declaration.ImportClause
  clause := clauseNode.AsImportClause()
  clauseTypeOnly := clauseNode.IsTypeOnly()
  names := make([]importedName, 0)
  if name := clause.Name(); name != nil {
    names = append(names, importedName{name: "default", local: name, node: name, typeOnly: clauseTypeOnly})
  }
  if bindings := clause.NamedBindings; bindings != nil {
    switch bindings.Kind {
    case shimast.KindNamespaceImport:
      names = append(names, importedName{name: "*", local: bindings.Name(), node: bindings, typeOnly: clauseTypeOnly})
    case shimast.KindNamedImports:
      for _, element := range bindings.AsNamedImports().Elements.Nodes {
        names = append(names, importedName{
          name:     takenName(element),
          local:    element.Name(),
          node:     element,
          typeOnly: clauseTypeOnly || element.IsTypeOnly(),
        })
      }
    }
  }
  return names, clauseTypeOnly || allTypeOnly(names)
}

// reexportedNamesOf returns the names that `export … from` takes, and whether it
// takes types alone. Without a file, the name `*` has no range.
func reexportedNamesOf(
  file *shimast.SourceFile,
  node *shimast.Node,
  declaration *shimast.ExportDeclaration,
) ([]importedName, bool) {
  declarationTypeOnly := declaration.IsTypeOnly
  clause := declaration.ExportClause
  // `export *` has no clause, and `export * as name` has one of its own.
  if clause == nil || clause.Kind == shimast.KindNamespaceExport {
    pos, end := exportStarRange(file, node, declaration.ModuleSpecifier)
    return []importedName{{name: "*", pos: pos, end: end, typeOnly: declarationTypeOnly}}, declarationTypeOnly
  }
  named := clause.AsNamedExports()
  names := make([]importedName, 0, len(named.Elements.Nodes))
  for _, element := range named.Elements.Nodes {
    names = append(names, importedName{
      name:     takenName(element),
      node:     element,
      typeOnly: declarationTypeOnly || element.IsTypeOnly(),
    })
  }
  return names, declarationTypeOnly || allTypeOnly(names)
}

func allTypeOnly(names []importedName) bool {
  if len(names) == 0 {
    return false
  }
  for _, name := range names {
    if !name.typeOnly {
      return false
    }
  }
  return true
}

func exportStarRange(
  file *shimast.SourceFile,
  declaration *shimast.Node,
  moduleSpecifier *shimast.Node,
) (int, int) {
  if file == nil {
    // The boundaries rules ask for the names alone.
    return -1, -1
  }
  start, _ := tokenRange(file, declaration)
  limit, _ := tokenRange(file, moduleSpecifier)
  scanner := shimscanner.NewScanner()
  scanner.SetText(file.Text()[start:limit])
  scanner.SetSkipTrivia(true)
  for token := scanner.Scan(); token != shimast.KindAsteriskToken && token != shimast.KindEndOfFile; {
    token = scanner.Scan()
  }
  return start + scanner.TokenStart(), start + scanner.TokenEnd()
}

// nodeModules holds the modules of Node that a program can name without the
// `node:` prefix. The value tells whether one is for general use, as the package
// `builtin-modules` lists them. The deprecated `punycode` and `sys` and the
// modules with an underscore, which Node wrote for itself, are not. A subpath is a
// module of its own.
var nodeModules = map[string]bool{
  "_http_agent":         false,
  "_http_client":        false,
  "_http_common":        false,
  "_http_incoming":      false,
  "_http_outgoing":      false,
  "_http_server":        false,
  "_stream_duplex":      false,
  "_stream_passthrough": false,
  "_stream_readable":    false,
  "_stream_transform":   false,
  "_stream_wrap":        false,
  "_stream_writable":    false,
  "_tls_common":         false,
  "_tls_wrap":           false,
  "assert":              true,
  "assert/strict":       true,
  "async_hooks":         true,
  "buffer":              true,
  "child_process":       true,
  "cluster":             true,
  "console":             true,
  "constants":           true,
  "crypto":              true,
  "dgram":               true,
  "diagnostics_channel": true,
  "dns":                 true,
  "dns/promises":        true,
  "domain":              true,
  "events":              true,
  "fs":                  true,
  "fs/promises":         true,
  "http":                true,
  "http2":               true,
  "https":               true,
  "inspector":           true,
  "inspector/promises":  true,
  "module":              true,
  "net":                 true,
  "os":                  true,
  "path":                true,
  "path/posix":          true,
  "path/win32":          true,
  "perf_hooks":          true,
  "process":             true,
  "punycode":            false,
  "querystring":         true,
  "readline":            true,
  "readline/promises":   true,
  "repl":                true,
  "stream":              true,
  "stream/consumers":    true,
  "stream/promises":     true,
  "stream/web":          true,
  "string_decoder":      true,
  "sys":                 false,
  "timers":              true,
  "timers/promises":     true,
  "tls":                 true,
  "trace_events":        true,
  "tty":                 true,
  "url":                 true,
  "util":                true,
  "util/types":          true,
  "v8":                  true,
  "vm":                  true,
  "wasi":                true,
  "worker_threads":      true,
  "zlib":                true,
}

// isNodeModule reports whether specifier names a module of Node: `fs`, `node:fs`
// or `node:test`, which only the prefix reaches.
func isNodeModule(specifier string) bool {
  switch specifier {
  case "node:sea", "node:sqlite", "node:test", "node:test/reporters":
    return true
  }
  _, known := nodeModules[strings.TrimPrefix(specifier, "node:")]
  return known
}
