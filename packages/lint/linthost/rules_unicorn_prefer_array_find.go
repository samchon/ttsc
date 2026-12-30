// unicorn/prefer-array-find: `arr.filter(predicate)[0]` walks the entire
// array building an intermediate list only to read its first element.
// `arr.find(predicate)` stops at the first match and returns the same value,
// and `arr.findLast(predicate)` does so from the end.
//
// AST-only. The rule reports a `filter` call of which one element is read:
//
//   - `.filter(f)[0]`, `.filter(f).at(0)` and `.filter(f).shift()`;
//   - `.filter(f).at(-1)` and `.filter(f).pop()`, which want `findLast`;
//   - `[x] = a.filter(f)`, in a declaration or an assignment;
//   - `const xs = a.filter(f)` when every use of `xs` is `xs[0]` or `[x] = xs`.
//
// The whole chain is reported, and for the last two the `filter` call. A write
// to the element has no `find` form, and an exported variable has uses that the
// file does not show. `unicornCallsWithCallback` tells an array's `filter` by its
// spelling.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-array-find.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferArrayFind struct{}

func (unicornPreferArrayFind) Name() string { return "unicorn/prefer-array-find" }
func (unicornPreferArrayFind) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindElementAccessExpression, shimast.KindCallExpression,
    shimast.KindVariableDeclaration, shimast.KindBinaryExpression,
  }
}
func (unicornPreferArrayFind) Check(ctx *Context, node *shimast.Node) {
  switch node.Kind {
  case shimast.KindElementAccessExpression:
    if unicornReadsFirstElement(node) && unicornFiltersAnArray(stripParens(node.Expression())) {
      ctx.Report(node, "Prefer `Array#find()` over `Array#filter(...)[0]`.")
    }
  case shimast.KindCallExpression:
    unicornCheckFilterThenTake(ctx, node)
  case shimast.KindVariableDeclaration:
    declaration := node.AsVariableDeclaration()
    filter := stripParens(declaration.Initializer)
    if filter == nil || !unicornFiltersAnArray(filter) || hasQuestionDot(stripParens(filter.Expression())) {
      return
    }
    if name := declaration.Name(); unicornTakesOneElement(name) ||
      name.Kind == shimast.KindIdentifier && unicornOnlyFirstElementIsRead(ctx, node) {
      ctx.Report(filter, "Prefer `Array#find()` when only the first match is read.")
    }
  case shimast.KindBinaryExpression:
    assignment := node.AsBinaryExpression()
    if assignment.OperatorToken.Kind != shimast.KindEqualsToken || !unicornTakesOneElement(stripParens(assignment.Left)) {
      return
    }
    if filter := stripParens(assignment.Right); unicornFiltersAnArray(filter) && !hasQuestionDot(stripParens(filter.Expression())) {
      ctx.Report(filter, "Prefer `Array#find()` when only the first match is read.")
    }
  }
}

// unicornCheckFilterThenTake reports a method that takes one end of a filtered
// array.
func unicornCheckFilterThenTake(ctx *Context, node *shimast.Node) {
  receiver, method, ok := propertyAccessParts(node.Expression())
  if !ok || hasQuestionDot(node) || hasQuestionDot(stripParens(node.Expression())) {
    return
  }
  arguments := node.Arguments()
  replacement := ""
  switch {
  case method == "shift" && len(arguments) == 0:
    replacement = "find"
  case method == "pop" && len(arguments) == 0:
    replacement = "findLast"
  case method == "at" && len(arguments) == 1 && unicornPreferIncludesIsZero(arguments[0]):
    replacement = "find"
  case method == "at" && len(arguments) == 1 && unicornPreferIncludesIsNegativeOne(arguments[0]):
    replacement = "findLast"
  default:
    return
  }
  if unicornFiltersAnArray(stripParens(receiver)) {
    ctx.Report(node, "Prefer `Array#"+replacement+"()` over `Array#filter(...)."+method+"()`.")
  }
}

// unicornFiltersAnArray reports whether node is `xs.filter(callback)`, with or
// without a `this` value.
func unicornFiltersAnArray(node *shimast.Node) bool {
  return unicornCallsWithCallback(node, "filter") && len(node.Arguments()) <= 2
}

// unicornReadsFirstElement reports whether access is `value[0]` and only read.
func unicornReadsFirstElement(access *shimast.Node) bool {
  if !unicornPreferIncludesIsZero(access.AsElementAccessExpression().ArgumentExpression) {
    return false
  }
  target, _ := outsideWrappers(access)
  return !isWrittenReference(target)
}

// unicornTakesOneElement reports whether target destructures the first element
// of an array and nothing else, as `[x]` and `[x = 1]` do.
func unicornTakesOneElement(target *shimast.Node) bool {
  switch target.Kind {
  case shimast.KindArrayBindingPattern:
    elements := target.AsBindingPattern().Elements.Nodes
    return len(elements) == 1 && elements[0].Kind == shimast.KindBindingElement && elements[0].Name() != nil &&
      elements[0].AsBindingElement().DotDotDotToken == nil
  case shimast.KindArrayLiteralExpression:
    elements := target.AsArrayLiteralExpression().Elements.Nodes
    return len(elements) == 1 && elements[0].Kind != shimast.KindSpreadElement &&
      elements[0].Kind != shimast.KindOmittedExpression
  }
  return false
}

// unicornOnlyFirstElementIsRead reports whether the variable of declaration is
// used, and only for its first element.
func unicornOnlyFirstElementIsRead(ctx *Context, declaration *shimast.Node) bool {
  if statement := declaration.Parent.Parent; statement.Kind == shimast.KindVariableStatement &&
    hasModifier(statement, shimast.KindExportKeyword) {
    return false
  }
  name := declaration.Name()
  scopes := lexicalScopesOf(ctx, name)
  binding := scopes.bindingOf(name)
  if binding == nil || binding.name != name {
    return false
  }
  used := false
  for _, reference := range unicornUsesByName(ctx)[identifierText(name)] {
    if scopes.bindingOf(reference) != binding {
      continue
    }
    if !unicornReadsOnlyTheFirst(reference) {
      return false
    }
    used = true
  }
  return used
}

// unicornReadsOnlyTheFirst reports whether reference stands in `xs[0]`, or on
// the right of `[x] = xs`.
func unicornReadsOnlyTheFirst(reference *shimast.Node) bool {
  value, parent := outsideWrappers(reference)
  switch parent.Kind {
  case shimast.KindElementAccessExpression:
    return parent.Expression() == value && unicornReadsFirstElement(parent)
  case shimast.KindVariableDeclaration:
    return parent.Initializer() == value && unicornTakesOneElement(parent.Name())
  case shimast.KindBinaryExpression:
    assignment := parent.AsBinaryExpression()
    return assignment.Right == value && assignment.OperatorToken.Kind == shimast.KindEqualsToken &&
      unicornTakesOneElement(stripParens(assignment.Left))
  }
  return false
}

func init() {
  Register(unicornPreferArrayFind{})
}
