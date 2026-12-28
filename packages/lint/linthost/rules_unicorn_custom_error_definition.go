// unicorn/custom-error-definition: a class that extends a built-in
// `Error` constructor inherits the `message` and `stack` plumbing but
// not a sensible `name`. The canonical custom-error shape calls
// `super(message)` so the inherited fields are initialized AND sets
// `this.name` to the subclass identifier so engines and loggers can
// distinguish it from generic `Error` instances.
//
// AST-only: visit each `ClassDeclaration` / `ClassExpression`. Match
// the `extends <Identifier>` clause against the eight built-in Error
// constructors. When a constructor exists, fire if its body contains
// no `super(...)` call. Whether that call forwards `message` and whether
// `this.name` is assigned is not checked: a base class or a helper may do both,
// and one file does not show it.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/custom-error-definition.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

var unicornCustomErrorDefinitionBaseNames = map[string]struct{}{
  "Error":          {},
  "EvalError":      {},
  "RangeError":     {},
  "ReferenceError": {},
  "SyntaxError":    {},
  "TypeError":      {},
  "URIError":       {},
  "AggregateError": {},
}

type unicornCustomErrorDefinition struct{}

func (unicornCustomErrorDefinition) Name() string {
  return "unicorn/custom-error-definition"
}
func (unicornCustomErrorDefinition) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindClassDeclaration, shimast.KindClassExpression}
}
func (unicornCustomErrorDefinition) Check(ctx *Context, node *shimast.Node) {
  if !unicornCustomErrorDefinitionExtendsError(ctx, node) {
    return
  }
  members := classMembers(node)
  for _, member := range members {
    if member == nil || member.Kind != shimast.KindConstructor {
      continue
    }
    ctor := member.AsConstructorDeclaration()
    if ctor == nil || ctor.Body == nil {
      continue
    }
    if !unicornCustomErrorDefinitionBodyCallsSuper(ctor.Body) {
      ctx.Report(node, "A custom `Error` subclass should call `super(message)` and set `this.name`.")
      return
    }
  }
}

// unicornCustomErrorDefinitionExtendsError reports whether the base of class is
// one of the built-in Error constructors.
func unicornCustomErrorDefinitionExtendsError(ctx *Context, class *shimast.Node) bool {
  base := superclassExpression(class)
  return base != nil && globalNameIn(ctx, base, unicornCustomErrorDefinitionBaseNames) != ""
}

// unicornCustomErrorDefinitionBodyCallsSuper reports whether the body of a
// constructor calls `super(...)` itself. The call in a nested arrow does not
// initialize `Error`'s prototype state.
func unicornCustomErrorDefinitionBodyCallsSuper(body *shimast.Node) bool {
  return anyOfFunctionBody(body, func(node *shimast.Node) bool {
    return node.Kind == shimast.KindCallExpression && node.Expression().Kind == shimast.KindSuperKeyword
  })
}

func init() {
  Register(unicornCustomErrorDefinition{})
}
