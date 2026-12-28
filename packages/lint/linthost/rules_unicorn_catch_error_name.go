// unicorn/catch-error-name: one name for the parameter that holds a caught
// value lets a reader know it at sight. `err`, `e` and `exception` say no more
// than `error`.
//
// The rule reads the parameter of a `catch` clause and of a function written in
// place as the handler of a promise: the argument of `promise.catch(handler)`
// and the second one of `promise.then(done, handler)`. The method name decides,
// as upstream. A name that ends in the expected one says more, `parseError`,
// and one with underscores behind it keeps clear of an outer name, `error_`, so
// both pass. So do an unused `_` and a name that a pattern of `ignore` matches.
// A destructured parameter has no name.
//
// The fix renames the parameter with its uses, and adds underscores until the
// name is free. It is withheld when the option is no usable name, and when the
// block declares the parameter again by `var`.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/catch-error-name.md
package linthost

import (
  "encoding/json"
  "regexp"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornCatchErrorName struct{ optionsRule }

type unicornCatchErrorNameOptions struct {
  name   string
  ignore []*regexp.Regexp
}

var unicornCatchErrorNameOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (unicornCatchErrorNameOptions, error) {
  options := unicornCatchErrorNameOptions{name: "error"}
  err := readRuleObject(raw, map[string]func(json.RawMessage) error{
    "name":   textOption(&options.name),
    "ignore": patternListOption(&options.ignore),
  })
  return options, err
})

func (unicornCatchErrorName) Name() string { return "unicorn/catch-error-name" }
func (unicornCatchErrorName) ValidateOptions(raw json.RawMessage) error {
  _, err := unicornCatchErrorNameOptionsCache.get(raw)
  return err
}
func (unicornCatchErrorName) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCatchClause, shimast.KindArrowFunction, shimast.KindFunctionExpression}
}
func (unicornCatchErrorName) Check(ctx *Context, node *shimast.Node) {
  options, err := unicornCatchErrorNameOptionsCache.getForContext(ctx)
  if err != nil {
    return
  }
  rename := unicornCatchRenameOf(ctx, options, node)
  if rename == nil {
    return
  }
  wanted := rename.to
  if wanted == "" {
    wanted = options.name
  }
  message := "The catch parameter `" + identifierText(rename.parameter) + "` should be named `" + wanted + "`."
  if rename.to == "" {
    ctx.Report(rename.parameter, message)
    return
  }
  edits := []TextEdit{unicornCatchRenameEdit(ctx, rename.parameter, rename.to)}
  for _, use := range rename.uses {
    edits = append(edits, unicornCatchRenameEdit(ctx, use, rename.to))
  }
  ctx.ReportFix(rename.parameter, message, edits...)
}

// allows reports whether a caught value may have the name.
func (options unicornCatchErrorNameOptions) allows(name string) bool {
  for _, candidate := range []string{name, strings.TrimRight(name, "_")} {
    if strings.HasSuffix(candidate, options.name) ||
      strings.HasSuffix(candidate, upperUnicornPreventAbbreviationsFirst(options.name)) {
      return true
    }
    for _, pattern := range options.ignore {
      if pattern.MatchString(candidate) {
        return true
      }
    }
  }
  return false
}

// unicornCatchRename is a parameter with another name than the expected one,
// its uses, and the name to give it, which is empty when there is none.
type unicornCatchRename struct {
  parameter *shimast.Node
  uses      []*shimast.Node
  to        string
}

type unicornCatchRenamesKey struct{}

// unicornCatchRenameOf returns the renaming of the parameter of owner, a clause
// or a function, or nil when the parameter may stay.
func unicornCatchRenameOf(ctx *Context, options unicornCatchErrorNameOptions, owner *shimast.Node) *unicornCatchRename {
  parameter := unicornCatchParameter(owner)
  if parameter == nil || options.allows(identifierText(parameter)) {
    return nil
  }
  known := map[*shimast.Node]*unicornCatchRename{}
  if cached, ok := ctx.fileValue(unicornCatchRenamesKey{}); ok {
    known = cached.(map[*shimast.Node]*unicornCatchRename)
  }
  if rename, ok := known[owner]; ok {
    return rename
  }
  uses, redeclared := unicornCatchUses(ctx, owner, parameter)
  var rename *unicornCatchRename
  if identifierText(parameter) != "_" || len(uses) != 0 {
    rename = &unicornCatchRename{parameter: parameter, uses: uses}
    if !redeclared {
      rename.to = unicornCatchFreeName(ctx, options, owner, rename)
    }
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

// unicornCatchUses returns the identifiers in owner that stand for parameter,
// and whether owner declares it again.
func unicornCatchUses(ctx *Context, owner, parameter *shimast.Node) (uses []*shimast.Node, redeclared bool) {
  scopes, name := lexicalScopesOf(ctx, owner), identifierText(parameter)
  walkDescendants(owner, func(node *shimast.Node) {
    if node == parameter || identifierText(node) != name {
      return
    }
    if binding := scopes.bindingOf(node); binding == nil || binding.name != parameter {
      return
    }
    switch parent := node.Parent; {
    case unicornNamesAValue(node):
      uses = append(uses, node)
    case parent.Kind == shimast.KindVariableDeclaration && parent.Name() == node,
      parent.Kind == shimast.KindBindingElement && parent.Name() == node:
      redeclared = true
    }
  })
  return uses, redeclared
}

// unicornNamesAValue reports whether node stands for a value, in the code, in a
// `typeof` type or in a type predicate.
func unicornNamesAValue(node *shimast.Node) bool {
  if isValueReference(node) {
    return true
  }
  for node.Parent.Kind == shimast.KindQualifiedName && node.Parent.AsQualifiedName().Left == node {
    node = node.Parent
  }
  switch parent := node.Parent; parent.Kind {
  case shimast.KindTypeQuery:
    return parent.AsTypeQueryNode().ExprName == node
  case shimast.KindTypePredicate:
    return parent.AsTypePredicateNode().ParameterName == node
  }
  return false
}

// unicornCatchFreeName returns the expected name, with underscores behind it
// until neither the parameter nor one of its uses would meet another value of
// that name, or "" when the option is no usable name.
func unicornCatchFreeName(ctx *Context, options unicornCatchErrorNameOptions, owner *shimast.Node, rename *unicornCatchRename) string {
  name := options.name
  if !unicornPreventAbbreviationsValidIdentifier(name) {
    name += "_"
    if !unicornPreventAbbreviationsValidIdentifier(name) {
      return ""
    }
  }
  scopes := lexicalScopesOf(ctx, owner)
  taken := map[string]bool{}
  // A name that no scope declares is a global, which the parameter would hide.
  walkDescendants(owner, func(node *shimast.Node) {
    if text := identifierText(node); strings.HasPrefix(text, name) && unicornNamesAValue(node) && scopes.bindingOf(node) == nil {
      taken[text] = true
    }
  })
  // A clause around this one may be renamed by the same run.
  for around := owner.Parent; around != nil; around = around.Parent {
    if outer := unicornCatchRenameOf(ctx, options, around); outer != nil {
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

// unicornCatchRenameEdit writes name over identifier. A shorthand property
// keeps its key.
func unicornCatchRenameEdit(ctx *Context, identifier *shimast.Node, name string) TextEdit {
  start, end := tokenRange(ctx.File, identifier)
  if identifier.Parent.Kind == shimast.KindShorthandPropertyAssignment {
    name = identifierText(identifier) + ": " + name
  }
  return TextEdit{Pos: start, End: end, Text: name}
}

func init() {
  Register(unicornCatchErrorName{})
}
