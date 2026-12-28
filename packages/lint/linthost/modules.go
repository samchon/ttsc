// What a name or an expression reads from which module, and which names an import
// or an export brings. The scopes of the file tell which declaration a name has.
package linthost

import (
  "slices"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// securityModulePath names a member of a module: `promises.readFile` of `fs`.
// An empty path is the module itself.
type securityModulePath struct {
  module string
  path   []string
}

// securityFactsKey keeps the securityFacts of a file in its memo.
type securityFactsKey struct{}

// securityFacts is what the rules learned about the bindings of a file. Each
// binding is judged once, however many calls read it.
type securityFacts struct {
  modules map[*shadowBinding]*securityModulePath
  written map[*shadowBinding]bool
}

// securityWrittenCollectCount counts the searches for the written bindings of a
// file. A test requires one for each file.
var securityWrittenCollectCount atomic.Int64

func securityFactsOf(ctx *Context) *securityFacts {
  if cached, ok := ctx.fileValue(securityFactsKey{}); ok {
    return cached.(*securityFacts)
  }
  facts := &securityFacts{modules: map[*shadowBinding]*securityModulePath{}}
  ctx.setFileValue(securityFactsKey{}, facts)
  return facts
}

// writes reports whether the file gives binding another value after its
// declaration.
func (facts *securityFacts) writes(ctx *Context, binding *shadowBinding) bool {
  if facts.written == nil {
    facts.written = securityWrittenBindings(ctx)
  }
  return facts.written[binding]
}

// securityWrittenBindings returns the bindings the file writes to after their
// declaration, with those that a second `var` declares again.
func securityWrittenBindings(ctx *Context) map[*shadowBinding]bool {
  securityWrittenCollectCount.Add(1)
  written := map[*shadowBinding]bool{}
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

// securityModulePathOf returns the member of a module that node reads through
// an import, a require, `process.getBuiltinModule`, the variables that hold them
// and their members, or nil.
// It follows the declaration of each name, as eslint-plugin-security does.
func securityModulePathOf(ctx *Context, node *shimast.Node) *securityModulePath {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return nil
  }
  if node.Kind == shimast.KindIdentifier {
    return securityModulePathOfBinding(ctx, lexicalScopesOf(ctx, node).bindingOf(node))
  }
  if module, ok := requireExpressionModule(node); ok {
    return &securityModulePath{module: module}
  }
  if node.Kind == shimast.KindCallExpression {
    if arguments := node.Arguments(); len(arguments) == 1 && readsGetBuiltinModule(ctx, node) {
      if module := stringLiteralText(arguments[0]); module != "" {
        return &securityModulePath{module: module}
      }
    }
    return nil
  }
  member, ok := referenceMemberParts(node)
  if !ok || member.staticKey == nil || member.private {
    return nil
  }
  return securityModulePathOf(ctx, member.object).member(*member.staticKey)
}

// member returns the path of a member of path. The default export of a CommonJS
// module is the module.
func (path *securityModulePath) member(names ...string) *securityModulePath {
  if path == nil {
    return nil
  }
  next := &securityModulePath{module: path.module, path: slices.Clone(path.path)}
  for _, name := range names {
    if name != "default" {
      next.path = append(next.path, name)
    }
  }
  return next
}

func securityModulePathOfBinding(ctx *Context, binding *shadowBinding) *securityModulePath {
  if binding == nil {
    return nil
  }
  facts := securityFactsOf(ctx)
  if known, ok := facts.modules[binding]; ok {
    return known
  }
  // A declaration that reads itself finds no module.
  facts.modules[binding] = nil
  var found *securityModulePath
  switch declaration := binding.declaration; declaration.Kind {
  case shimast.KindVariableDeclaration:
    if names, ok := destructuredNames(binding.name, declaration); ok {
      found = securityModulePathOf(ctx, declaration.AsVariableDeclaration().Initializer).member(names...)
    }
  case shimast.KindImportClause, shimast.KindNamespaceImport:
    found = importedModulePath(declaration)
  case shimast.KindImportSpecifier:
    imported := declaration.AsImportSpecifier().PropertyName
    if imported == nil {
      imported = declaration.Name()
    }
    found = importedModulePath(declaration).member(shimast.NodeText(imported))
  case shimast.KindImportEqualsDeclaration:
    if reference := declaration.AsImportEqualsDeclaration().ModuleReference; reference != nil &&
      reference.Kind == shimast.KindExternalModuleReference {
      found = &securityModulePath{module: stringLiteralText(reference.AsExternalModuleReference().Expression)}
    }
  }
  facts.modules[binding] = found
  return found
}

// importedModulePath returns the module of the import declaration around node.
func importedModulePath(node *shimast.Node) *securityModulePath {
  for node.Kind != shimast.KindImportDeclaration {
    node = node.Parent
  }
  return &securityModulePath{module: stringLiteralText(node.AsImportDeclaration().ModuleSpecifier)}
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
  name     string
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
    names = append(names, importedName{name: "default", node: name, typeOnly: clauseTypeOnly})
  }
  if bindings := clause.NamedBindings; bindings != nil {
    switch bindings.Kind {
    case shimast.KindNamespaceImport:
      names = append(names, importedName{name: "*", node: bindings, typeOnly: clauseTypeOnly})
    case shimast.KindNamedImports:
      for _, element := range bindings.AsNamedImports().Elements.Nodes {
        specifier := element.AsImportSpecifier()
        imported := specifier.PropertyName
        if imported == nil {
          imported = specifier.Name()
        }
        names = append(names, importedName{
          name:     moduleExportNameText(imported),
          node:     element,
          typeOnly: clauseTypeOnly || specifier.IsTypeOnly,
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
    specifier := element.AsExportSpecifier()
    imported := specifier.PropertyName
    if imported == nil {
      imported = specifier.Name()
    }
    names = append(names, importedName{
      name:     moduleExportNameText(imported),
      node:     element,
      typeOnly: declarationTypeOnly || specifier.IsTypeOnly,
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

// publicNodeModules holds the modules of Node by their names without the `node:`
// prefix. A module that only the prefix reaches is not among them, nor is one
// for internal use such as `_http_agent`. The import sorter counts the latter as
// built in and has them in nodeBuiltinModules.
var publicNodeModules = map[string]struct{}{
  "assert":              {},
  "assert/strict":       {},
  "async_hooks":         {},
  "buffer":              {},
  "child_process":       {},
  "cluster":             {},
  "console":             {},
  "constants":           {},
  "crypto":              {},
  "dgram":               {},
  "diagnostics_channel": {},
  "dns":                 {},
  "dns/promises":        {},
  "domain":              {},
  "events":              {},
  "fs":                  {},
  "fs/promises":         {},
  "http":                {},
  "http2":               {},
  "https":               {},
  "inspector":           {},
  "inspector/promises":  {},
  "module":              {},
  "net":                 {},
  "os":                  {},
  "path":                {},
  "path/posix":          {},
  "path/win32":          {},
  "perf_hooks":          {},
  "process":             {},
  "punycode":            {},
  "querystring":         {},
  "readline":            {},
  "readline/promises":   {},
  "repl":                {},
  "stream":              {},
  "stream/consumers":    {},
  "stream/promises":     {},
  "stream/web":          {},
  "string_decoder":      {},
  "sys":                 {},
  "timers":              {},
  "timers/promises":     {},
  "tls":                 {},
  "trace_events":        {},
  "tty":                 {},
  "url":                 {},
  "util":                {},
  "util/types":          {},
  "v8":                  {},
  "vm":                  {},
  "wasi":                {},
  "worker_threads":      {},
  "zlib":                {},
}
