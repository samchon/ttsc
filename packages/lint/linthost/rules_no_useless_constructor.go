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

import shimast "github.com/microsoft/typescript-go/shim/ast"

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

func init() {
  Register(noUselessConstructor{})
}
