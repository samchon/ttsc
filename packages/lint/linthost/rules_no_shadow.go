// noShadow reports a binding whose name matches a binding of a scope around it.
// The inner declaration silently obscures the outer one: readers expect `outer`
// inside the body to mean the outer binding, but it now resolves to the inner
// one. The pattern is almost always an accidental rebind during refactoring.
// https://eslint.org/docs/latest/rules/no-shadow
//
// Each binding that scopes.go collects is compared with the scopes around its
// own. As in the defaults of typescript-eslint, an outer variable declared after
// the inner one is not hidden by it, while an outer function, type alias or
// interface is, because it is hoisted. A type and a value never hide each other.
// https://typescript-eslint.io/rules/no-shadow/
//
// Ambient bodies and the parameters of a signature without a body bind nothing
// here. The scopes hold the names of namespaces for other rules, while this rule
// passes over them.
package linthost

import (
  "cmp"
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noShadow struct{}

func (noShadow) Name() string           { return "no-shadow" }
func (noShadow) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (noShadow) Check(ctx *Context, node *shimast.Node) {
  if node == nil {
    return
  }
  // Both walks of the file read the collection, so the order is made in a copy.
  bindings := slices.Clone(lexicalScopesOf(ctx, node).bindings)
  slices.SortStableFunc(bindings, func(left, right *lexicalBinding) int {
    return cmp.Compare(left.name.Pos(), right.name.Pos())
  })
  for _, binding := range bindings {
    name := identifierText(binding.name)
    // A type that shares its name with a value of its scope counts as that value.
    if binding.declaration.Kind == shimast.KindModuleDeclaration || binding.scope.declared(name) != binding {
      continue
    }
    for scope := binding.scope.parent; scope != nil; scope = scope.parent {
      outer := scope.declared(name)
      if outer == nil || outer.declaration.Kind == shimast.KindModuleDeclaration {
        continue
      }
      if binding.isType == outer.isType && !namesInitializerOf(binding, outer) && !precedesDeclaration(binding, outer) &&
        !(isStaticMethodTypeParameter(binding.declaration) && isClassTypeParameter(outer.declaration)) {
        ctx.Report(binding.name, "'"+name+"' is already declared in the upper scope.")
      }
      break
    }
  }
}

// isStaticMethodTypeParameter reports whether declaration is a type parameter of
// a static method, which cannot read the ones of its class.
func isStaticMethodTypeParameter(declaration *shimast.Node) bool {
  return declaration.Kind == shimast.KindTypeParameter && declaration.Parent.Kind == shimast.KindMethodDeclaration &&
    declaration.Parent.ModifierFlags()&shimast.ModifierFlagsStatic != 0
}

func isClassTypeParameter(declaration *shimast.Node) bool {
  return declaration.Kind == shimast.KindTypeParameter &&
    (declaration.Parent.Kind == shimast.KindClassDeclaration || declaration.Parent.Kind == shimast.KindClassExpression)
}

// namesInitializerOf reports whether the binding is the own name of a function
// or class expression that outer starts with: `const a = function a() {}`. The
// expression may stand in a branch of `||`, `&&`, `??` or `?:`, but not inside a
// call.
func namesInitializerOf(binding, outer *lexicalBinding) bool {
  expression := binding.declaration
  if expression.Kind != shimast.KindFunctionExpression && expression.Kind != shimast.KindClassExpression {
    return false
  }
  for {
    expression = skipParents(expression)
    parent := expression.Parent
    switch parent.Kind {
    case shimast.KindVariableDeclaration, shimast.KindBindingElement, shimast.KindParameter:
      return parent.Name() == outer.name && parent.Initializer() == expression
    case shimast.KindConditionalExpression:
      if parent.AsConditionalExpression().Condition == expression {
        return false
      }
    case shimast.KindBinaryExpression:
      switch parent.AsBinaryExpression().OperatorToken.Kind {
      case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
      default:
        return false
      }
    default:
      return false
    }
    expression = parent
  }
}

// precedesDeclaration reports whether outer is declared later and does not exist
// yet where the binding stands.
func precedesDeclaration(binding, outer *lexicalBinding) bool {
  switch outer.declaration.Kind {
  case shimast.KindFunctionDeclaration, shimast.KindTypeAliasDeclaration, shimast.KindInterfaceDeclaration:
    return false
  }
  return binding.name.End() <= outer.name.Pos()
}

func init() {
  Register(noShadow{})
}
