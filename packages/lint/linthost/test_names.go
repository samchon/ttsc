package linthost

import (
  "slices"
  "strings"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// testTool is what the rules for one test tool ask about a name of a file.
type testTool struct {
  // exports are the names of the functions the rules read.
  exports []string
  // defaultExport is the function that a default import of the tool gives.
  defaultExport string
  // owns reports whether a package is the tool or hands its functions on.
  owns func(module string) bool
  // adopts reports whether a name of an unknown package is the tool's. A package
  // of fixtures exports an extended `test`.
  adopts bool
}

var (
  // unitTestTool is Jest and Vitest, whose functions have the same names.
  unitTestTool = &testTool{
    exports: []string{
      "test", "it", "fit", "xit", "xtest",
      "describe", "suite", "fdescribe", "xdescribe",
      "beforeAll", "beforeEach", "afterAll", "afterEach",
      "expect", "expectTypeOf", "assert",
    },
    owns: func(module string) bool {
      return module == "expect" || module == "bun:test" ||
        (strings.Contains(module, "jest") || strings.Contains(module, "vitest")) && !strings.Contains(module, "playwright")
    },
    adopts: true,
  }
  playwrightTool = &testTool{
    exports:       []string{"test", "expect"},
    defaultExport: "test",
    owns:          func(module string) bool { return strings.Contains(module, "playwright") },
    adopts:        true,
  }
  // cypressTool is Cypress with the functions of Mocha, which it bundles.
  cypressTool = &testTool{
    exports: []string{"cy", "it", "specify", "test", "before", "beforeEach"},
    owns:    func(module string) bool { return strings.Contains(module, "cypress") || module == "mocha" },
  }
  testTools = []*testTool{unitTestTool, playwrightTool, cypressTool}
)

// otherTestPackages export functions that share a name with those of the tools
// above and behave differently.
var otherTestPackages = []string{
  "@hapi/code", "@hapi/lab", "@japa/assert", "@japa/expect", "@japa/runner", "@std/expect", "@std/testing",
  "ava", "chai", "earl", "jasmine", "node:test", "qunit", "tap", "tape", "test", "uvu", "zora",
}

// testNames tells what the names of one file mean to one tool.
//
// It follows the declaration of each name, so a function of another library is
// not the tool's, and one with another name in this file is.
type testNames struct {
  tool *testTool
  // paths holds for each declaration what pathOfName answers.
  paths map[*shadowBinding][]string
  // chains holds the chain of each call that starts at a function of the tool.
  chains map[*shimast.Node][]string
}

type testNamesKey struct{ tool *testTool }

// testNamesCollectCount counts the collections. A test requires one for each
// file, whatever the number of rules.
var testNamesCollectCount atomic.Int64

func testNamesOf(ctx *Context, tool *testTool) *testNames {
  if cached, ok := ctx.fileValue(testNamesKey{tool}); ok {
    return cached.(*testNames)
  }
  testNamesCollectCount.Add(1)
  names := &testNames{
    tool:   tool,
    paths:  map[*shadowBinding][]string{},
    chains: map[*shimast.Node][]string{},
  }
  forEachFileCall(ctx, func(node *shimast.Node, call *shimast.CallExpression, chain []string) {
    if own := names.rename(ctx, callChainRoot(call.Expression), chain); own != nil {
      names.chains[node] = own
    }
  })
  ctx.setFileValue(testNamesKey{tool}, names)
  return names
}

// testChainOf returns the chain of a call under the names of the tool, or nil for
// a call of something else. `check.only()` gives test, only when the file has
// `import { test as check }`.
func testChainOf(ctx *Context, tool *testTool, call *shimast.Node) []string {
  return testNamesOf(ctx, tool).chains[call]
}

// forEachTestCall visits the calls of the file that start at a function of the
// tool, with the chain testChainOf gives.
func forEachTestCall(ctx *Context, tool *testTool, visit func(node *shimast.Node, call *shimast.CallExpression, chain []string)) {
  names := testNamesOf(ctx, tool)
  if len(names.chains) == 0 {
    return
  }
  forEachFileNode(ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    if chain := names.chains[node]; chain != nil {
      visit(node, node.AsCallExpression(), chain)
    }
  })
}

// bodyAsserts reports whether a callback of body calls one of names or a member
// of it. The function may come from any library, since a test that asserts with
// another one asserts too.
func bodyAsserts(ctx *Context, tool *testTool, body *shimast.Node, names ...string) bool {
  return containsNode(body, func(node *shimast.Node) bool {
    if node.Kind != shimast.KindCallExpression {
      return false
    }
    chain := testChainOf(ctx, tool, node)
    if chain == nil {
      chain = callChain(node.Expression())
    }
    return len(chain) != 0 && slices.Contains(names, chain[0])
  })
}

// rename replaces the first name of chain, which root spells, by what the tool
// calls it. It returns nil when the result names no function of the tool.
func (n *testNames) rename(ctx *Context, root *shimast.Node, chain []string) []string {
  if identifierText(root) == "" {
    return nil
  }
  path := n.pathOfName(ctx, root)
  if path == nil {
    return nil
  }
  return n.exported(slices.Concat(path, chain[1:]))
}

// exported returns path when it starts at a function of the tool, or nil.
func (n *testNames) exported(path []string) []string {
  if len(path) == 0 || !slices.Contains(n.tool.exports, path[0]) {
    return nil
  }
  return path
}

// pathOfName returns the members that lead from the tool to what the identifier
// reads. The path of a namespace import is empty, and that of a name of something
// else is nil.
func (n *testNames) pathOfName(ctx *Context, identifier *shimast.Node) []string {
  binding := lexicalScopesOf(ctx, identifier).bindingOf(identifier)
  if binding == nil || isAmbientDeclaration(binding.declaration) {
    return n.exported([]string{identifierText(identifier)})
  }
  if path, known := n.paths[binding]; known {
    return path
  }
  // A declaration that reads itself finds nothing.
  n.paths[binding] = nil
  path := n.pathOfBinding(ctx, binding)
  n.paths[binding] = path
  return path
}

func (n *testNames) pathOfBinding(ctx *Context, binding *shadowBinding) []string {
  if source := securityModulePathOfBinding(ctx, binding); source != nil {
    return n.pathOfImport(source, binding)
  }
  members, known := []string(nil), false
  switch binding.declaration.Kind {
  case shimast.KindVariableDeclaration, shimast.KindParameter:
    members, known = destructuredNames(binding.name, binding.declaration)
  }
  if !known {
    return nil
  }
  if binding.declaration.Kind == shimast.KindParameter {
    if len(members) == 0 {
      return nil
    }
    // A runner hands its functions to a callback, as in `({ expect }) => {}`.
    return n.exported(members[len(members)-1:])
  }
  initializer := binding.declaration.Initializer()
  if len(members) == 0 {
    return n.pathOfValue(ctx, initializer, identifierText(binding.name))
  }
  if path := n.pathOfValue(ctx, initializer, ""); path != nil {
    return n.exported(slices.Concat(path, members))
  }
  if isGlobalObject(ctx, unwrapReferenceExpression(initializer), "globalThis", "window", "global", "self") ||
    calledFromProject(ctx, initializer) {
    return n.exported(members)
  }
  return nil
}

// pathOfImport answers pathOfName for a name that a module gives.
func (n *testNames) pathOfImport(source *securityModulePath, binding *shadowBinding) []string {
  kind := binding.declaration.Kind
  switch {
  case n.tool.owns(source.module):
    if len(source.path) != 0 {
      return n.exported(source.path)
    }
    if n.tool.defaultExport != "" && (kind == shimast.KindImportClause || kind == shimast.KindImportSpecifier) {
      return []string{n.tool.defaultExport}
    }
    return []string{}
  case isProjectModule(source.module):
    if len(source.path) != 0 {
      return n.exported(source.path)
    }
    if kind == shimast.KindNamespaceImport {
      return []string{}
    }
    // Only the name tells what the default export of a file is.
    return n.exported([]string{identifierText(binding.name)})
  case n.tool.adopts && !isOtherTestPackage(source.module):
    return n.exported(source.path)
  }
  return nil
}

// pathOfValue answers pathOfName for the value of a variable called name.
func (n *testNames) pathOfValue(ctx *Context, node *shimast.Node, name string) []string {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return nil
  }
  switch node.Kind {
  case shimast.KindIdentifier:
    return n.pathOfName(ctx, node)
  case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
    return n.rename(ctx, callChainRoot(node), callChain(node))
  case shimast.KindConditionalExpression:
    // `const run = enabled ? test : test.skip` declares tests either way.
    conditional := node.AsConditionalExpression()
    left, right := n.pathOfValue(ctx, conditional.WhenTrue, ""), n.pathOfValue(ctx, conditional.WhenFalse, "")
    if len(left) != 0 && len(right) != 0 && left[0] == right[0] {
      return left[:1:1]
    }
  case shimast.KindAwaitExpression:
    imported := unwrapReferenceExpression(node.Expression())
    if imported == nil || imported.Kind != shimast.KindCallExpression || imported.Expression().Kind != shimast.KindImportKeyword {
      return nil
    }
    if arguments := imported.Arguments(); len(arguments) != 0 && n.tool.owns(stringLiteralText(arguments[0])) {
      return []string{}
    }
  case shimast.KindCallExpression:
    return n.pathOfResult(ctx, node, name)
  }
  return nil
}

// pathOfResult answers pathOfName for a variable called name that holds the
// result of a call.
func (n *testNames) pathOfResult(ctx *Context, node *shimast.Node, name string) []string {
  chain := n.rename(ctx, callChainRoot(node), callChain(node))
  if n.tool == cypressTool && chain != nil {
    // A command returns the chain on which the next one is called.
    return chain
  }
  if chain != nil {
    last := len(chain) - 1
    switch {
    case chain[last] == "extend" || chain[last] == "configure":
      return chain[:last:last]
    case slices.Contains(testFunctionMakers, chain[last]):
      return slices.Concat(chain, []string{madeTestFunction})
    }
    return nil
  }
  if n.tool != cypressTool {
    // `mergeTests(first, second)` and other wrappers return what they take.
    for _, argument := range node.Arguments() {
      argument = unwrapReferenceExpression(argument)
      if identifierText(argument) == "" {
        continue
      }
      if path := n.pathOfName(ctx, argument); len(path) == 1 {
        return path
      }
    }
  }
  if calledFromProject(ctx, node) {
    return n.exported([]string{name})
  }
  return nil
}

// calledFromProject reports whether node calls a function that another file of
// the project exports. Such a call can return the functions of any tool.
func calledFromProject(ctx *Context, node *shimast.Node) bool {
  node = unwrapReferenceExpression(node)
  if node == nil || node.Kind != shimast.KindCallExpression {
    return false
  }
  root := callChainRoot(node)
  if identifierText(root) == "" {
    return false
  }
  source := securityModulePathOf(ctx, root)
  return source != nil && isProjectModule(source.module)
}

// isProjectModule reports whether a specifier names a file of the project, by a
// path or by one of the usual aliases for one.
func isProjectModule(module string) bool {
  return strings.HasPrefix(module, ".") || strings.HasPrefix(module, "/") || strings.HasPrefix(module, "~") ||
    strings.HasPrefix(module, "#") || strings.HasPrefix(module, "@/")
}

// isOtherTestPackage reports whether module belongs to a test tool that the rules
// of this one say nothing about.
func isOtherTestPackage(module string) bool {
  if slices.ContainsFunc(testTools, func(tool *testTool) bool { return tool.owns(module) }) {
    return true
  }
  return slices.ContainsFunc(otherTestPackages, func(name string) bool {
    return module == name || strings.HasPrefix(module, name+"/")
  })
}
