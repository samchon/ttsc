// explicitFunctionReturnType requires every named function declaration
// or class/object method to carry an explicit return-type annotation.
// An explicit return type pins the public contract: a body change cannot
// silently shift the inferred type, and readers see the result without
// running the inference algorithm in their head.
//
// AST-only baseline. The rule fires on FunctionDeclaration and
// MethodDeclaration whose `Type` field is nil. Arrow functions and
// function expressions are intentionally skipped — they appear in too
// many contextually-typed positions (callbacks, IIFEs, variables with a
// type annotation) where the typescript-eslint upstream rule itself
// exempts them, and pattern-matching every exemption from the AST alone
// is too noisy. The conservative narrowing keeps the rule actionable
// for the two declaration forms whose return type is unambiguously
// part of the API. As upstream does by default, it accepts a method whose
// object literal has a written type, and a function that only returns a
// function with a written return type.
// https://typescript-eslint.io/rules/explicit-function-return-type/
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type explicitFunctionReturnType struct{}

func (explicitFunctionReturnType) Name() string {
  return "typescript/explicit-function-return-type"
}
func (explicitFunctionReturnType) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindMethodDeclaration,
  }
}
func (explicitFunctionReturnType) Check(ctx *Context, node *shimast.Node) {
  var typeNode *shimast.Node
  switch node.Kind {
  case shimast.KindFunctionDeclaration:
    decl := node.AsFunctionDeclaration()
    if decl == nil {
      return
    }
    // Overload signatures (no body) already separate the return type
    // onto each declaration; skip the implementation signature when
    // it has no body either.
    if decl.Body == nil {
      return
    }
    typeNode = decl.Type
  case shimast.KindMethodDeclaration:
    decl := node.AsMethodDeclaration()
    if decl == nil {
      return
    }
    if decl.Body == nil {
      return
    }
    typeNode = decl.Type
  }
  if typeNode != nil || explicitReturnTypeIsWrittenInside(node) || explicitReturnTypeIsWrittenAround(node) {
    return
  }
  ctx.Report(node, "Missing return type on function — add an explicit return-type annotation.")
}

// explicitReturnTypeIsWrittenInside reports whether function does nothing but
// return a function whose own return type is written. The inner signature is
// then the whole result.
func explicitReturnTypeIsWrittenInside(function *shimast.Node) bool {
  returned := function.Body()
  if returned != nil && returned.Kind == shimast.KindBlock {
    statements := returned.Statements()
    if len(statements) != 1 || statements[0].Kind != shimast.KindReturnStatement {
      return false
    }
    returned = statements[0].AsReturnStatement().Expression
  }
  returned = stripParens(returned)
  if returned == nil || returned.Kind != shimast.KindArrowFunction && returned.Kind != shimast.KindFunctionExpression {
    return false
  }
  return returned.Type() != nil || explicitReturnTypeIsWrittenInside(returned)
}

// explicitReturnTypeIsWrittenAround reports whether method belongs to an object
// literal that takes its type from an annotation, an assertion, a parameter it
// is passed to or the return type of the function that returns it.
func explicitReturnTypeIsWrittenAround(method *shimast.Node) bool {
  value := method.Parent
  if value == nil || value.Kind != shimast.KindObjectLiteralExpression {
    return false
  }
  for value.Parent != nil {
    parent := value.Parent
    switch parent.Kind {
    case shimast.KindParenthesizedExpression:
      value = parent
    case shimast.KindPropertyAssignment:
      value = parent.Parent
    case shimast.KindVariableDeclaration, shimast.KindPropertyDeclaration, shimast.KindParameter:
      return parent.Type() != nil
    case shimast.KindAsExpression, shimast.KindTypeAssertionExpression, shimast.KindSatisfiesExpression,
      shimast.KindCallExpression, shimast.KindNewExpression, shimast.KindJsxExpression:
      return true
    case shimast.KindArrowFunction:
      return parent.Type() != nil
    case shimast.KindReturnStatement:
      for function := parent.Parent; function != nil; function = function.Parent {
        if isFunctionLikeKind(function) {
          return function.Type() != nil
        }
      }
      return false
    default:
      return false
    }
  }
  return false
}

func init() {
  Register(explicitFunctionReturnType{})
}
