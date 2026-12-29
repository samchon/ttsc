// unicorn/catch-error-name: one name for the parameter that holds a caught
// value lets a reader know it at sight. `err`, `e` and `exception` say no more
// than `error`.
//
// The rule reads the parameter of a `catch` clause and of a function written in
// place as the handler of a promise: the argument of `promise.catch(handler)`
// and the second one of `promise.then(done, handler)`. The method name decides,
// as upstream. A name that ends in `error` or `Error` says more, `parseError`,
// and one with underscores behind it keeps clear of an outer name, `error_`, so
// both pass. So does an unused `_`. A destructured parameter has no name.
//
// The message names the first of `error`, `error_` and so on that is free where
// the parameter is declared and used.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/catch-error-name.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornCatchErrorName struct{}

func (unicornCatchErrorName) Name() string { return "unicorn/catch-error-name" }
func (unicornCatchErrorName) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCatchClause, shimast.KindArrowFunction, shimast.KindFunctionExpression}
}
func (unicornCatchErrorName) Check(ctx *Context, node *shimast.Node) {
  if rename := unicornCatchRenameOf(ctx, node); rename != nil {
    ctx.Report(rename.parameter, "The catch parameter `"+identifierText(rename.parameter)+"` should be named `"+rename.to+"`.")
  }
}

// unicornCatchRename is a parameter with another name than the expected one,
// its uses, and the name to give it.
type unicornCatchRename struct {
  parameter *shimast.Node
  uses      []*shimast.Node
  to        string
}

type unicornCatchRenamesKey struct{}

// unicornCatchRenameOf returns the renaming of the parameter of owner, a clause
// or a function, or nil when the parameter may stay.
func unicornCatchRenameOf(ctx *Context, owner *shimast.Node) *unicornCatchRename {
  parameter := unicornCatchParameter(owner)
  if parameter == nil {
    return nil
  }
  if name := strings.TrimRight(identifierText(parameter), "_"); strings.HasSuffix(name, "error") || strings.HasSuffix(name, "Error") {
    return nil
  }
  known := map[*shimast.Node]*unicornCatchRename{}
  if cached, ok := ctx.fileValue(unicornCatchRenamesKey{}); ok {
    known = cached.(map[*shimast.Node]*unicornCatchRename)
  }
  if rename, ok := known[owner]; ok {
    return rename
  }
  uses := unicornCatchUses(ctx, owner, parameter)
  var rename *unicornCatchRename
  if identifierText(parameter) != "_" || len(uses) != 0 {
    rename = &unicornCatchRename{parameter: parameter, uses: uses}
    rename.to = unicornCatchFreeName(ctx, owner, rename)
  }
  known[owner] = rename
  ctx.setFileValue(unicornCatchRenamesKey{}, known)
  return rename
}

// unicornCatchParameter returns the name of the parameter by which owner takes
// a caught value, or nil.
func unicornCatchParameter(owner *shimast.Node) *shimast.Node {
  var name *shimast.Node
  switch owner.Kind {
  case shimast.KindCatchClause:
    if declaration := owner.AsCatchClause().VariableDeclaration; declaration != nil {
      name = declaration.Name()
    }
  case shimast.KindArrowFunction, shimast.KindFunctionExpression:
    parameters := owner.Parameters()
    if len(parameters) == 0 || !unicornHandlesRejection(owner) {
      return nil
    }
    parameter := parameters[0].AsParameterDeclaration()
    if parameter.Initializer != nil || parameter.DotDotDotToken != nil || identifierText(parameters[0].Name()) == "this" {
      return nil
    }
    name = parameters[0].Name()
  }
  if name == nil || name.Kind != shimast.KindIdentifier {
    return nil
  }
  return name
}

// unicornHandlesRejection reports whether function is written as the handler of
// `promise.catch(…)`, or as the second one of `promise.then(…, …)`.
func unicornHandlesRejection(function *shimast.Node) bool {
  argument := skipParents(function)
  if argument.Parent == nil || argument.Parent.Kind != shimast.KindCallExpression {
    return false
  }
  call := argument.Parent.AsCallExpression()
  callee := stripParens(call.Expression)
  if call.QuestionDotToken != nil || callee.Kind != shimast.KindPropertyAccessExpression {
    return false
  }
  arguments := call.Arguments.Nodes
  switch identifierText(callee.Name()) {
  case "catch":
    return len(arguments) == 1 && arguments[0] == argument
  case "then":
    return len(arguments) == 2 && arguments[1] == argument && arguments[0].Kind != shimast.KindSpreadElement
  }
  return false
}

// unicornCatchUses returns the identifiers in owner that stand for parameter.
func unicornCatchUses(ctx *Context, owner, parameter *shimast.Node) []*shimast.Node {
  scopes, name, uses := lexicalScopesOf(ctx, owner), identifierText(parameter), []*shimast.Node{}
  walkDescendants(owner, func(node *shimast.Node) {
    if node == parameter || identifierText(node) != name || !namesValue(node) {
      return
    }
    if binding := scopes.bindingOf(node); binding != nil && binding.name == parameter {
      uses = append(uses, node)
    }
  })
  return uses
}

// unicornCatchFreeName returns `error`, with underscores behind it until neither
// the parameter nor one of its uses would meet another value of that name.
func unicornCatchFreeName(ctx *Context, owner *shimast.Node, rename *unicornCatchRename) string {
  name := "error"
  scopes := lexicalScopesOf(ctx, owner)
  taken := map[string]bool{}
  // A name that no scope declares is a global, which the parameter would hide.
  walkDescendants(owner, func(node *shimast.Node) {
    if text := identifierText(node); strings.HasPrefix(text, name) && namesValue(node) && scopes.bindingOf(node) == nil {
      taken[text] = true
    }
  })
  // A clause around this one is to be renamed as well.
  for around := owner.Parent; around != nil; around = around.Parent {
    if outer := unicornCatchRenameOf(ctx, around); outer != nil {
      for _, use := range outer.uses {
        taken[outer.to] = taken[outer.to] || nodeHolds(owner, use)
      }
    }
  }
  // The parameter cannot read a name of the body, but it cannot share it either.
  body := owner
  if owner.Kind == shimast.KindCatchClause {
    body = owner.AsCatchClause().Block
  }
  if scope := scopes.opened[body]; scope != nil {
    for declared := range scope.names {
      taken[declared] = true
    }
  }
  isFree := func() bool {
    if taken[name] || scopes.bindingNamed(rename.parameter, name) != nil {
      return false
    }
    for _, use := range rename.uses {
      if scopes.bindingNamed(use, name) != nil {
        return false
      }
    }
    return true
  }
  for !isFree() {
    name += "_"
  }
  return name
}

func init() {
  Register(unicornCatchErrorName{})
}
