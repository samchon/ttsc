// preferRestParams: a non-arrow function body that reads from
// `arguments` is using the legacy variadic-argument shape that predates
// ES6 rest parameters. Replacing the `arguments` access with
// `(...args)` declares the variadic contract on the signature, makes
// the parameter list iterable like every other JS array, and lets a
// reader see the variadic intent without reading the body.
// https://eslint.org/docs/latest/rules/prefer-rest-params
//
// AST-only: each visited function-like that owns its own `arguments`
// binding (function declaration, function expression, method, accessor,
// constructor — i.e. NOT an arrow function) is scanned for every
// `Identifier(arguments)` use inside its parameters and body that no
// declaration of the file binds, such as a parameter `arguments`. The walk
// enters arrow functions, which share the binding, and stops at every
// function that owns one, after the computed name and the decorators that the
// code around that function evaluates. Names like `obj.arguments` or `{ arguments: 1 }`
// are skipped because they reference an unrelated member. So are named
// members such as `arguments.length`, which a rest parameter does not
// always replace.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type preferRestParams struct{}

func (preferRestParams) Name() string { return "prefer-rest-params" }
func (preferRestParams) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindMethodDeclaration,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
    shimast.KindConstructor,
  }
}
func (preferRestParams) Check(ctx *Context, node *shimast.Node) {
  if node.Body() == nil {
    return
  }
  var find func(*shimast.Node) bool
  find = func(child *shimast.Node) bool {
    if child.Kind != shimast.KindArrowFunction && isFunctionLikeKind(child) {
      forEachOuterPart(child, find)
      return false
    }
    if identifierText(child) == "arguments" && !preferRestParamsAllows(child) &&
      lexicalScopesOf(ctx, child).bindingOf(child) == nil {
      ctx.Report(child, "Use rest parameters (`...args`) instead of `arguments`.")
    }
    child.ForEachChild(find)
    return false
  }
  for _, parameter := range node.Parameters() {
    find(parameter)
  }
  find(node.Body())
}

// preferRestParamsAllows reports whether an identifier `arguments` names a
// member or a declaration, or reads a named member of the arguments object.
func preferRestParamsAllows(identifier *shimast.Node) bool {
  parent := identifier.Parent
  switch parent.Kind {
  case shimast.KindPropertyAccessExpression:
    return true
  case shimast.KindShorthandPropertyAssignment:
    return false
  case shimast.KindBindingElement:
    if parent.AsBindingElement().PropertyName == identifier {
      return true
    }
  }
  return parent.Name() == identifier
}

func init() {
  Register(preferRestParams{})
}
