// noInvalidThis: reject `this` references that have no meaningful
// binding — that is, `this` used outside any function-like context or
// class static block. At the top level of a module (and in strict-mode
// scripts) `this` is `undefined`, so reading from it usually signals a
// copy-paste from a class method.
//
// Arrow functions inherit `this` from their enclosing lexical scope, so
// the rule walks past arrow boundaries when searching for a binding
// site. Plain function declarations, function expressions, methods,
// accessors, constructors, class static blocks, and class field
// initializers each create their own `this` and stop the walk.
// https://eslint.org/docs/latest/rules/no-invalid-this
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noInvalidThis struct{}

func (noInvalidThis) Name() string           { return "no-invalid-this" }
func (noInvalidThis) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindThisKeyword} }
func (noInvalidThis) Check(ctx *Context, node *shimast.Node) {
  if hasThisBindingAncestor(node) {
    return
  }
  ctx.Report(node, "Unexpected 'this'.")
}

// hasThisBindingAncestor reports whether `node` is lexically enclosed by
// a construct that defines its own `this`. Arrow functions are skipped
// because they capture `this` from the surrounding scope; the walk only
// stops on a real binding site or at the SourceFile root.
func hasThisBindingAncestor(node *shimast.Node) bool {
  for child, cur := node, node.Parent; cur != nil; child, cur = cur, cur.Parent {
    if child.Kind == shimast.KindComputedPropertyName || child.Kind == shimast.KindDecorator {
      // These run before their member exists, with the `this` around it.
      if cur.Kind == shimast.KindParameter && cur.Parent != nil {
        cur = cur.Parent
      }
      continue
    }
    switch cur.Kind {
    case shimast.KindFunctionDeclaration,
      shimast.KindFunctionExpression,
      shimast.KindMethodDeclaration,
      shimast.KindGetAccessor,
      shimast.KindSetAccessor,
      shimast.KindConstructor,
      shimast.KindClassStaticBlockDeclaration,
      // A field initializer runs with `this` bound to the instance, or to
      // the class for a static field.
      shimast.KindPropertyDeclaration:
      return true
    }
  }
  return false
}

func init() {
  Register(noInvalidThis{})
}
