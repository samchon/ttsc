// noUselessConstructor: report class constructors that contribute
// nothing beyond what the engine would synthesize on its own. Two
// shapes fire:
//
//   - Empty base constructor, no parameters, no restricted visibility or
//     decorator effects. A derived empty body is not this shape: its implicit
//     constructor would invoke super with every caller argument.
//
//   - Derived constructor that does nothing but forward to `super(...args)`
//     unchanged. The default constructor of a subclass already forwards
//     every argument to `super`, so an explicit `constructor(...args) {
//     super(...args); }` is redundant. The forwarded parameter list and
//     the `super` call's argument list must be identical rest-spreads of
//     the same name — modifying, reordering, or filtering the arguments
//     means the constructor still has a purpose and is left alone.
//     `super(...arguments)` forwards them as well.
//
// Constructors that carry parameter properties (`constructor(private x:
// number)`), restricted or reopened visibility or decorator effects are skipped: removing
// them would change the class shape or its observable metadata, so they
// are never "useless" by this rule's standard.
// https://typescript-eslint.io/rules/no-useless-constructor/
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// noUselessConstructor detects empty base construction and unchanged derived
// rest forwarding. Fixed argument lists have meaning even when each declared
// parameter is passed through, because they filter additional caller arguments.
type noUselessConstructor struct{}

func (noUselessConstructor) Name() string           { return "no-useless-constructor" }
func (noUselessConstructor) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindConstructor} }
func (noUselessConstructor) Check(ctx *Context, node *shimast.Node) {
  if node.Body() == nil {
    return
  }
  // Accessibility modifiers (`private`/`protected`) on the constructor
  // itself are load-bearing: they restrict who can `new` the class.
  // Removing the constructor would silently widen visibility. `public` in a
  // derived class reopens a constructor that the base restricts.
  restricting := shimast.ModifierFlagsPrivate | shimast.ModifierFlagsProtected
  if classExtendsAnother(node.Parent) {
    restricting |= shimast.ModifierFlagsPublic
  }
  if node.ModifierFlags()&restricting != 0 || len(node.Decorators()) != 0 {
    return
  }
  if hasParameterProperty(node) {
    return
  }
  statements := node.Body().Statements()
  params := node.Parameters()

  // Shape 1 is an empty base constructor. Derived classes require the separate
  // all-argument forwarding check below.
  if len(params) == 0 && len(statements) == 0 && !classExtendsAnother(node.Parent) {
    ctx.Report(node, "Useless empty constructor.")
    return
  }

  // Shape 2: derived class constructor that only forwards arguments to
  // `super(...args)` without modification. This is a forwarding syntax policy:
  // the synthetic derived constructor forwards all arguments directly, while
  // explicit rest spread also observes the array iterator.
  if classExtendsAnother(node.Parent) && len(statements) == 1 && isPlainSuperForwarder(params, statements[0]) {
    ctx.Report(node, "Useless constructor: forwards arguments to `super` unchanged.")
  }
}

// hasParameterProperty reports whether any constructor parameter carries
// TypeScript's canonical parameter-property modifier flag. Such parameters
// declare instance fields, so the constructor is doing real work even if its body is
// empty — removing it would drop the field.
func hasParameterProperty(node *shimast.Node) bool {
  return slices.ContainsFunc(node.Parameters(), func(parameter *shimast.Node) bool {
    return parameter.ModifierFlags()&shimast.ModifierFlagsParameterPropertyModifier != 0
  })
}

// isPlainSuperForwarder reports whether `stmt` is exactly
// `super(...name);` (an expression statement wrapping a CallExpression
// whose callee is the `super` keyword and whose only argument is a
// SpreadElement over an identifier) AND the constructor parameter list
// is exactly `(...name)` over the same identifier, or the name is
// `arguments` and every parameter is plain. Type annotations on
// the rest parameter are allowed — `(...args: unknown[])` still
// forwards unchanged.
func isPlainSuperForwarder(params []*shimast.Node, stmt *shimast.Node) bool {
  if stmt.Kind != shimast.KindExpressionStatement {
    return false
  }
  call := stripParens(stmt.Expression())
  if call.Kind != shimast.KindCallExpression || call.Expression().Kind != shimast.KindSuperKeyword ||
    len(call.Arguments()) != 1 || call.Arguments()[0].Kind != shimast.KindSpreadElement {
    return false
  }
  forwarded := identifierText(stripParens(call.Arguments()[0].Expression()))
  if slices.ContainsFunc(params, func(param *shimast.Node) bool { return !isPlainParameter(param) }) {
    return false
  }
  if forwarded == "arguments" {
    // `arguments` holds every caller argument, whatever plain parameters name.
    return true
  }
  // Only a single rest parameter preserves every caller argument. Zero or
  // fixed positional parameters filter additional arguments; even a fixed
  // prefix plus a rest changes missing arguments into explicit undefined.
  return len(params) == 1 && params[0].AsParameterDeclaration().DotDotDotToken != nil &&
    identifierText(params[0].Name()) == forwarded
}

// isPlainParameter reports whether a parameter only names its argument, as `name`
// and `...name` do. A pattern, a default value and a decorator do more, and a
// name that is still to be typed is none. A type annotation does not change what
// the parameter holds.
func isPlainParameter(param *shimast.Node) bool {
  declaration := param.AsParameterDeclaration()
  return declaration.Initializer == nil && declaration.QuestionToken == nil && len(param.Decorators()) == 0 &&
    identifierText(param.Name()) != ""
}

func init() {
  Register(noUselessConstructor{})
}
