// typescript/related-getter-setter-pairs reports a `get` accessor whose
// declared return type cannot be assigned to the parameter type of the `set`
// accessor of the same name in the same class, interface or object type. The
// pair presents a single field at the call site, so writing back what was read
// (`obj.value = obj.value`) must hold, but TypeScript lets the two accessors
// carry independent annotations.
// https://typescript-eslint.io/rules/related-getter-setter-pairs/
//
// Only this direction counts, as upstream. A setter that takes more than its
// getter returns, such as `get at(): Date` with `set at(value: Date | string)`,
// is what independent annotations are for.
//
// Type-aware. Both annotations are resolved through `GetTypeFromTypeNode`, so
// aliases, type parameters and union constituents count as what they mean. A
// pair without one of the annotations passes.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type relatedGetterSetterPairs struct{}

func (relatedGetterSetterPairs) Name() string {
  return "typescript/related-getter-setter-pairs"
}
func (relatedGetterSetterPairs) NeedsTypeChecker() bool { return true }
func (relatedGetterSetterPairs) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindGetAccessor}
}
func (relatedGetterSetterPairs) Check(ctx *Context, node *shimast.Node) {
  returned := node.Type()
  if returned == nil {
    // No annotated return type — nothing to compare against.
    return
  }
  setter := findSetterOf(node)
  if setter == nil {
    return
  }
  accepted := setterParameterType(setter)
  if accepted == nil || ctx.Checker.IsTypeAssignableTo(
    ctx.Checker.GetTypeFromTypeNode(returned), ctx.Checker.GetTypeFromTypeNode(accepted)) {
    return
  }
  name, known := staticPropertyName(node.Name())
  if !known {
    name = shimast.NodeText(node.Name())
  }
  ctx.Report(node, "Getter return type does not match the corresponding setter parameter type on `"+name+"`.")
}

// findSetterOf returns the `set` accessor beside a `get` accessor that writes
// the field it reads, or nil. A static accessor and one of the instances are two
// fields, and so are `#value` and `value`. The accessors of an object literal
// pass, as upstream.
func findSetterOf(getter *shimast.Node) *shimast.Node {
  name, static := getter.Name(), hasModifier(getter, shimast.KindStaticKeyword)
  key, known := staticPropertyName(name)
  for _, member := range containerMembers(getter.Parent) {
    if member.Kind != shimast.KindSetAccessor || hasModifier(member, shimast.KindStaticKeyword) != static {
      continue
    }
    if other := member.Name(); known && namesKey(other, key) ||
      name.Kind == shimast.KindPrivateIdentifier && other.Kind == shimast.KindPrivateIdentifier &&
        shimast.NodeText(name) == shimast.NodeText(other) {
      return member
    }
  }
  return nil
}

// setterParameterType returns the type-annotation node of a `set`
// accessor's single parameter. A setter without a parameter, or with a
// parameter that carries no annotation, returns nil — the rule cannot
// compare against an inferred type.
func setterParameterType(setter *shimast.Node) *shimast.Node {
  params := setter.Parameters()
  if len(params) == 0 {
    return nil
  }
  return params[0].Type()
}

func init() {
  Register(relatedGetterSetterPairs{})
}
