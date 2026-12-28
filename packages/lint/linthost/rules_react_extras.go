package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// reactJSXNoUndef rejects a component that nothing in scope declares or imports.
// For a member tag such as `<A.B>` it asks about the first name.
//
// As upstream does, it takes a name of any meaning for declared, a type too. It
// does not follow the workaround of upstream that takes the names of the first
// scope in the file for visible everywhere.
//
// Reference: https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/jsx-no-undef.md
type reactJSXNoUndef struct{}

func (reactJSXNoUndef) Name() string { return "react/jsx-no-undef" }
func (reactJSXNoUndef) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxOpeningElement, shimast.KindJsxSelfClosingElement}
}

func (reactJSXNoUndef) Check(ctx *Context, node *shimast.Node) {
  component := componentOfTag(node)
  if component == nil {
    return
  }
  name := identifierText(component)
  if lexicalScopesOf(ctx, component).bindingMeaning(component, name, anyMeaning, shimast.KindUnknown) == nil {
    ctx.Report(node, "'"+name+"' is not defined.")
  }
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
