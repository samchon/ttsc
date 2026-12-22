// typescript/no-useless-constructor: TS-aware extension of the core
// `no-useless-constructor` rule. A base-class constructor with an empty body
// is noise, because the engine generates the same default constructor anyway.
//
// The TS variant differs from the core rule in one detail: an empty base
// constructor that only names plain parameters is reported as well.
//
// Several things give an empty constructor a purpose, and each keeps it:
//
//   - a parameter property (`constructor(public foo: number) {}`) declares and
//     assigns the class field;
//   - `private` and `protected` restrict who can create an instance;
//   - `public` beside `extends` reopens a constructor that the base restricts;
//   - a parameter decorator registers the parameter for injection.
//
// typescript-eslint strict:
// https://typescript-eslint.io/rules/no-useless-constructor/
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type tsNoUselessConstructor struct{}

func (tsNoUselessConstructor) Name() string { return "typescript/no-useless-constructor" }
func (tsNoUselessConstructor) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindConstructor}
}
func (tsNoUselessConstructor) Check(ctx *Context, node *shimast.Node) {
  ctor := node.AsConstructorDeclaration()
  if ctor == nil || ctor.Body == nil {
    return
  }
  body := ctor.Body.AsBlock()
  if body == nil || body.Statements == nil {
    return
  }
  derived := node.Parent != nil && classExtendsAnother(node.Parent)
  modifiers := node.ModifierFlags()
  if modifiers&(shimast.ModifierFlagsPrivate|shimast.ModifierFlagsProtected) != 0 ||
    derived && modifiers&shimast.ModifierFlagsPublic != 0 ||
    len(node.Decorators()) != 0 {
    return
  }
  params := node.Parameters()
  for _, param := range params {
    if isParameterProperty(param) || param != nil && len(param.Decorators()) != 0 {
      return
    }
  }
  if derived {
    // The default constructor of a derived class passes every argument on. An
    // empty body does not, so only the plain forwarder repeats it.
    if len(body.Statements.Nodes) == 1 && isPlainSuperForwarder(params, body.Statements.Nodes[0]) {
      ctx.Report(node, "Useless constructor: forwards arguments to `super` unchanged.")
    }
    return
  }
  if len(body.Statements.Nodes) == 0 {
    ctx.Report(node, "Useless constructor with no parameter properties.")
  }
}

func init() {
  Register(tsNoUselessConstructor{})
}
