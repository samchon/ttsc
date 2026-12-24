// unicorn/prefer-set-has: a kept array that is only ever asked
// `items.includes(x)` is searched from its start each time, while `Set#has`
// looks the value up. The rule reports the array where it is declared.
//
// The variable must start as an array by the file's own words: an array
// literal, `new Array(...)`, `Array.from(...)`, `Array.of(...)` or a method that
// only arrays have, such as `.flat()`. Every use must be `items.includes(x)`
// with one argument, and there must be more than one, or one inside a function
// or a loop: a `Set` built for a single lookup costs more than the search. An
// exported array has uses the file does not show.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-set-has.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferSetHas struct{}

func (unicornPreferSetHas) Name() string { return "unicorn/prefer-set-has" }
func (unicornPreferSetHas) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVariableDeclaration}
}
func (unicornPreferSetHas) Check(ctx *Context, node *shimast.Node) {
  declaration := node.AsVariableDeclaration()
  name := declaration.Name()
  if name.Kind != shimast.KindIdentifier || declaration.Initializer == nil ||
    !unicornStartsAsArray(ctx, stripParens(declaration.Initializer)) {
    return
  }
  if statement := node.Parent.Parent; statement.Kind == shimast.KindVariableStatement && hasModifier(statement, shimast.KindExportKeyword) {
    return
  }
  scopes := lexicalScopesOf(ctx, name)
  binding := scopes.bindingOf(name)
  if binding == nil || binding.name != name {
    return
  }
  lookups, repeated := 0, false
  for _, reference := range unicornUsesByName(ctx)[identifierText(name)] {
    if scopes.bindingOf(reference) != binding {
      continue
    }
    if !unicornIsLookup(reference) {
      return
    }
    lookups++
    repeated = repeated || unicornRunsRepeatedly(reference, node)
  }
  if lookups > 1 || repeated {
    ctx.Report(name, "`"+identifierText(name)+"` is only searched, so it should be a `Set` that is asked with `has()`.")
  }
}

type unicornUsesByNameKey struct{}

// unicornUsesByName returns the identifiers of the file that use a binding, by
// name. The identifiers were once searched for each array of the file (#2940).
func unicornUsesByName(ctx *Context) map[string][]*shimast.Node {
  if cached, ok := ctx.fileValue(unicornUsesByNameKey{}); ok {
    return cached.(map[string][]*shimast.Node)
  }
  uses := map[string][]*shimast.Node{}
  forEachFileNode(ctx, shimast.KindIdentifier, func(node *shimast.Node) {
    // An export specifier and `typeof items` are uses, though no value is read.
    parent := node.Parent.Kind
    if isValueReference(node) || parent == shimast.KindExportSpecifier || parent == shimast.KindTypeQuery {
      name := identifierText(node)
      uses[name] = append(uses[name], node)
    }
  })
  ctx.setFileValue(unicornUsesByNameKey{}, uses)
  return uses
}

// unicornStartsAsArray reports whether the expression makes an array, by a form
// that no string and no typed array has.
func unicornStartsAsArray(ctx *Context, expression *shimast.Node) bool {
  switch expression.Kind {
  case shimast.KindArrayLiteralExpression:
    return true
  case shimast.KindNewExpression:
    return readsGlobal(ctx, expression.Expression(), "Array") != ""
  case shimast.KindCallExpression:
    callee := stripParens(expression.Expression())
    if readsGlobal(ctx, callee, "Array") != "" || readsGlobalMember(ctx, callee, "Array", "from") || readsGlobalMember(ctx, callee, "Array", "of") {
      return true
    }
    if callee.Kind != shimast.KindPropertyAccessExpression {
      return false
    }
    switch identifierText(callee.Name()) {
    case "flat", "flatMap", "toSpliced":
      return true
    }
  }
  return false
}

// unicornIsLookup reports whether the identifier is the receiver of
// `items.includes(x)`.
func unicornIsLookup(reference *shimast.Node) bool {
  access := reference.Parent
  if access.Kind != shimast.KindPropertyAccessExpression || identifierText(access.Name()) != "includes" ||
    access.AsPropertyAccessExpression().QuestionDotToken != nil {
    return false
  }
  call := access.Parent
  return call.Kind == shimast.KindCallExpression && call.Expression() == access &&
    call.AsCallExpression().QuestionDotToken == nil &&
    len(call.Arguments()) == 1 && call.Arguments()[0].Kind != shimast.KindSpreadElement
}

// unicornRunsRepeatedly reports whether a function or a loop around the
// reference, but not around the declaration, may run it more than once.
func unicornRunsRepeatedly(reference, declaration *shimast.Node) bool {
  for child, parent := reference, reference.Parent; parent != nil && !nodeHolds(parent, declaration); child, parent = parent, parent.Parent {
    switch parent.Kind {
    case shimast.KindWhileStatement, shimast.KindDoStatement:
      return true
    case shimast.KindForStatement:
      if child != parent.AsForStatement().Initializer {
        return true
      }
    case shimast.KindForInStatement, shimast.KindForOfStatement:
      if child == parent.AsForInOrOfStatement().Statement {
        return true
      }
    default:
      if isFunctionLikeKind(parent) {
        return true
      }
    }
  }
  return false
}

func init() {
  Register(unicornPreferSetHas{})
}
