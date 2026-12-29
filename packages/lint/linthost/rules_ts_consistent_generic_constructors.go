// typescript/consistent-generic-constructors: the type arguments of a new object
// may stand in the annotation, as in `const a: Map<string, 1> = new Map()`, or at
// the constructor, as in `const a = new Map<string, 1>()`. One place for all of
// them reads better.
//
// The rule reads variables, properties, and the parameters of functions other
// than arrow functions, as upstream does. It reports type arguments that stand
// only in the annotation. Both sides with arguments pass, and so do two different
// names. The annotation of a typed array stays, because the arguments of its
// constructor say something else.
//
// With `isolatedDeclarations` the compiler asks for the annotation, and nothing is
// reported.
// https://typescript-eslint.io/rules/consistent-generic-constructors
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type consistentGenericConstructors struct{}

var typedArrayNames = []string{
  "Float32Array", "Float64Array", "Int16Array", "Int32Array", "Int8Array",
  "Uint16Array", "Uint32Array", "Uint8Array", "Uint8ClampedArray",
}

func (consistentGenericConstructors) Name() string {
  return "typescript/consistent-generic-constructors"
}

// ReadsExternalState tells the engine that a finding rests on a compiler option.
// The rule asks for no type.
func (consistentGenericConstructors) ReadsExternalState() bool { return true }
func (consistentGenericConstructors) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVariableDeclaration, shimast.KindPropertyDeclaration, shimast.KindParameter}
}
func (consistentGenericConstructors) Check(ctx *Context, node *shimast.Node) {
  value, annotation := stripParens(node.Initializer()), node.Type()
  if value == nil || annotation == nil || value.Kind != shimast.KindNewExpression ||
    node.Kind == shimast.KindParameter && (node.Parent.Kind == shimast.KindArrowFunction || isParameterProperty(node)) {
    return
  }
  created := value.AsNewExpression()
  class, reference := stripParens(created.Expression), withoutTypeParens(annotation)
  if class.Kind != shimast.KindIdentifier || created.TypeArguments != nil || reference.Kind != shimast.KindTypeReference ||
    ctx.isolatedDeclarations() {
    return
  }
  typed := reference.AsTypeReferenceNode()
  if typed.TypeArguments == nil || identifierText(typed.TypeName) != identifierText(class) ||
    slices.Contains(typedArrayNames, identifierText(class)) && namesGlobal(ctx, class) {
    return
  }
  ctx.Report(node, "The generic type arguments should be specified as part of the constructor type arguments.")
}

func init() {
  Register(consistentGenericConstructors{})
}
