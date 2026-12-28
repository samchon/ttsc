package linthost

import (
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// reactJSXNoUndef rejects JSX elements whose tag is a bare uppercase
// identifier that has no value-level declaration anywhere in the source
// file. Lowercase tags are intrinsic HTML; qualified `<Foo.Bar>` forms
// are skipped because resolving the outer name requires module-level
// information that belongs to the type checker.
//
// Reference: https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/jsx-no-undef.md
type reactJSXNoUndef struct{}

func (reactJSXNoUndef) Name() string { return "react/jsx-no-undef" }
func (reactJSXNoUndef) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}

func (reactJSXNoUndef) Check(ctx *Context, node *shimast.Node) {
  info := reactJSXElementFromNode(node)
  if info.opening == nil {
    return
  }
  tagNode := reactExtrasOpeningTagNameNode(info.opening)
  name := identifierText(tagNode)
  if name == "" {
    return
  }
  first := name[0]
  if first < 'A' || first > 'Z' {
    return
  }
  if ctx.reactDeclaredNames()[name] {
    return
  }
  ctx.Report(info.opening, "'"+name+"' is not defined.")
}

// reactDisplayName rejects `React.memo(...)` / `forwardRef(...)`
// wrappers whose immediate argument is an anonymous function or arrow
// expression and that are not assigned to a named host (variable,
// object property, class property, or `export default`).
//
// Reference: https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/display-name.md
type reactDisplayName struct{}

func (reactDisplayName) Name() string           { return "react/display-name" }
func (reactDisplayName) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindCallExpression} }

func (reactDisplayName) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return
  }
  if !reactExtrasIsDisplayNameWrapperCall(call) {
    return
  }
  arg := stripParens(call.Arguments.Nodes[0])
  if arg == nil {
    return
  }
  switch arg.Kind {
  case shimast.KindArrowFunction:
    // arrow functions never carry an own name
  case shimast.KindFunctionExpression:
    fn := arg.AsFunctionExpression()
    if fn != nil && identifierText(fn.Name()) != "" {
      return
    }
  default:
    return
  }
  if reactExtrasCallHasNamedHost(node) {
    return
  }
  ctx.Report(node, "Component definition is missing display name.")
}

// reactExtrasOpeningTagNameNode returns the TagName node from either a
// JsxOpeningElement (the node on a paired JsxElement) or a
// JsxSelfClosingElement directly.
func reactExtrasOpeningTagNameNode(opening *shimast.Node) *shimast.Node {
  if opening == nil {
    return nil
  }
  switch opening.Kind {
  case shimast.KindJsxOpeningElement:
    el := opening.AsJsxOpeningElement()
    if el == nil {
      return nil
    }
    return el.TagName
  case shimast.KindJsxSelfClosingElement:
    el := opening.AsJsxSelfClosingElement()
    if el == nil {
      return nil
    }
    return el.TagName
  }
  return nil
}

// reactDeclaredNamesKey is the fileMemo sentinel under which a file's set
// of value-level declared names is cached.
type reactDeclaredNamesKey struct{}

// reactDeclaredNamesCollectCount records how many times
// reactExtrasFileDeclaredNames walks a file. The memoized accessor triggers
// it once per file, so a regression back to the per-tag walk makes this scale
// with the JSX-element count — the property the scaling test pins. Read only
// by tests; the per-file atomic add is negligible next to the walk it guards.
var reactDeclaredNamesCollectCount atomic.Int64

// reactDeclaredNames returns the set of value-level names declared anywhere
// in this file, computed once per file and cached on the shared fileMemo so
// react/jsx-no-undef does an O(1) membership check per capitalized tag rather
// than walking the whole file per JSX element. Without a memo (a Context built
// outside the engine) it recomputes, matching the pre-memoization behavior.
func (c *Context) reactDeclaredNames() map[string]bool {
  if cached, ok := c.fileValue(reactDeclaredNamesKey{}); ok {
    return cached.(map[string]bool)
  }
  names := reactExtrasFileDeclaredNames(c)
  c.setFileValue(reactDeclaredNamesKey{}, names)
  return names
}

// reactExtrasFileDeclaredNames collects every name bound in the source file
// by an import, a function or class, a variable, a parameter, an element of a
// destructuring pattern or an enum. It reads the whole file because JSX names
// resolve lexically in the surrounding closure, not against a single statement
// list.
func reactExtrasFileDeclaredNames(ctx *Context) map[string]bool {
  reactDeclaredNamesCollectCount.Add(1)
  names := map[string]bool{}
  forEachFileNodeOf(ctx, []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindClassDeclaration,
    shimast.KindClassExpression,
    shimast.KindVariableDeclaration,
    shimast.KindParameter,
    shimast.KindBindingElement,
    shimast.KindEnumDeclaration,
    shimast.KindImportClause,
    shimast.KindNamespaceImport,
    shimast.KindImportSpecifier,
    shimast.KindImportEqualsDeclaration,
  }, func(child *shimast.Node) {
    if name := identifierText(child.Name()); name != "" {
      names[name] = true
    }
  })
  return names
}

// reactExtrasIsDisplayNameWrapperCall reports whether the call
// expression is `React.memo`, `React.forwardRef`, or a bare `memo` /
// `forwardRef` invocation — the wrappers whose inner anonymous function
// loses its name unless `displayName` is set explicitly.
func reactExtrasIsDisplayNameWrapperCall(call *shimast.CallExpression) bool {
  if call == nil {
    return false
  }
  name := identifierText(call.Expression)
  if name == "memo" || name == "forwardRef" {
    return true
  }
  _, prop, ok := reactPropertyAccessParts(call.Expression)
  return ok && (prop == "memo" || prop == "forwardRef")
}

// reactExtrasCallHasNamedHost reports whether the call is initializing
// a named binding that supplies the component's display name — a
// variable declaration `const Foo = memo(...)`, an object property
// `{ Foo: memo(...) }`, a class property `Foo = memo(...)`, an assignment
// `Menu.Item = memo(...)`, or `export default memo(...)`. In those shapes the
// wrapper still produces a debuggable component, so the rule abstains. The name
// of an outer wrapper, as in `const Foo = memo(forwardRef(...))`, serves too.
func reactExtrasCallHasNamedHost(node *shimast.Node) bool {
  child, parent := outsideWrappers(node)
  if parent == nil {
    return false
  }
  switch parent.Kind {
  case shimast.KindCallExpression:
    call := parent.AsCallExpression()
    return call.Expression != child && reactExtrasIsDisplayNameWrapperCall(call) && reactExtrasCallHasNamedHost(parent)
  case shimast.KindBinaryExpression:
    assignment := parent.AsBinaryExpression()
    return assignment.Right == child && assignment.OperatorToken.Kind == shimast.KindEqualsToken
  case shimast.KindVariableDeclaration:
    v := parent.AsVariableDeclaration()
    if v != nil && identifierText(v.Name()) != "" {
      return true
    }
  case shimast.KindPropertyAssignment:
    return true
  case shimast.KindPropertyDeclaration:
    return true
  case shimast.KindExportAssignment:
    return true
  }
  return false
}

func init() {
  Register(reactJSXNoUndef{})
  Register(reactDisplayName{})
}
