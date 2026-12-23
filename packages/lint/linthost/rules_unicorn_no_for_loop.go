// unicorn/no-for-loop: the classic `for (let i = 0; i < arr.length; i++)`
// pattern is an index-based array walk that has a direct `for…of`
// translation. The index variable, the length re-read, and the manual
// increment are all incidental bookkeeping the language now expresses
// with one keyword; `arr.entries()` gives the index where the body needs it.
//
// The rule matches a `let i = 0` initializer, an `i < arr.length` condition in
// either order, an increment by one and a block as body. It reports only a loop
// that `for…of` can replace: the body reads `arr[i]`, uses the array for nothing
// else and assigns neither the element nor the index. The array is not
// type-checked.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-for-loop.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoForLoop struct{}

func (unicornNoForLoop) Name() string           { return "unicorn/no-for-loop" }
func (unicornNoForLoop) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindForStatement} }
func (unicornNoForLoop) Check(ctx *Context, node *shimast.Node) {
  stmt := node.AsForStatement()
  if stmt.Initializer == nil || stmt.Condition == nil || stmt.Incrementor == nil || stmt.Statement.Kind != shimast.KindBlock {
    return
  }
  index := indexInitializerName(stmt.Initializer)
  name := identifierText(index)
  if name == "" || !isIncrementOf(stmt.Incrementor, name) {
    return
  }
  array := indexedArrayOf(stmt.Condition, name)
  if array != nil && unicornOnlyReadsElements(ctx, stmt.Statement, array, index) {
    ctx.Report(node, "Use `for…of` over an index-based `for` loop over an array.")
  }
}

// indexInitializerName returns the variable name of a `let i = 0`
// initializer, or nil when the initializer is anything else.
func indexInitializerName(init *shimast.Node) *shimast.Node {
  if init == nil || init.Kind != shimast.KindVariableDeclarationList {
    return nil
  }
  list := init.AsVariableDeclarationList()
  if list == nil || list.Declarations == nil || len(list.Declarations.Nodes) != 1 {
    return nil
  }
  decl := list.Declarations.Nodes[0].AsVariableDeclaration()
  if decl == nil || decl.Initializer == nil {
    return nil
  }
  if numericLiteralText(stripParens(decl.Initializer)) != "0" {
    return nil
  }
  return decl.Name()
}

// indexedArrayOf returns the array of an `i < array.length` or
// `array.length > i` condition, or nil. Counters such as `i < n` walk no array.
func indexedArrayOf(condition *shimast.Node, index string) *shimast.Node {
  node := stripParens(condition)
  if node.Kind != shimast.KindBinaryExpression {
    return nil
  }
  comparison := node.AsBinaryExpression()
  lesser, greater := comparison.Left, comparison.Right
  switch comparison.OperatorToken.Kind {
  case shimast.KindLessThanToken:
  case shimast.KindGreaterThanToken:
    lesser, greater = greater, lesser
  default:
    return nil
  }
  length, ok := referenceMemberParts(stripParens(greater))
  if !ok || length.staticKey == nil || *length.staticKey != "length" || identifierText(stripParens(lesser)) != index {
    return nil
  }
  if array := stripParens(length.object); array.Kind == shimast.KindIdentifier {
    return array
  }
  return nil
}

// isIncrementOf reports whether node adds one to name: `i++`, `++i`, `i += 1`.
func isIncrementOf(node *shimast.Node, name string) bool {
  node = stripParens(node)
  switch node.Kind {
  case shimast.KindPostfixUnaryExpression:
    update := node.AsPostfixUnaryExpression()
    return update.Operator == shimast.KindPlusPlusToken && identifierText(stripParens(update.Operand)) == name
  case shimast.KindPrefixUnaryExpression:
    update := node.AsPrefixUnaryExpression()
    return update.Operator == shimast.KindPlusPlusToken && identifierText(stripParens(update.Operand)) == name
  case shimast.KindBinaryExpression:
    addition := node.AsBinaryExpression()
    return addition.OperatorToken.Kind == shimast.KindPlusEqualsToken &&
      identifierText(stripParens(addition.Left)) == name && numericLiteralText(stripParens(addition.Right)) == "1"
  }
  return false
}

// unicornOnlyReadsElements reports whether body reads `array[index]`, touches
// the array in no other way and leaves the index alone.
// A declaration in the body that takes either name is another variable.
func unicornOnlyReadsElements(ctx *Context, body, array, index *shimast.Node) bool {
  scopes := lexicalScopesOf(ctx, array)
  arrayBinding, indexBinding := scopes.bindingOf(array), scopes.bindingOf(index)
  readsIndex := func(node *shimast.Node) bool {
    return identifierText(node) == identifierText(index) && scopes.bindingOf(node) == indexBinding
  }
  reads, only := false, true
  walkDescendants(body, func(node *shimast.Node) {
    if !only || !isValueReference(node) {
      return
    }
    if readsIndex(node) {
      only = !isWrittenReference(node)
      return
    }
    if identifierText(node) != identifierText(array) || scopes.bindingOf(node) != arrayBinding {
      return
    }
    element := node.Parent
    if element.Kind != shimast.KindElementAccessExpression || element.Expression() != node ||
      !readsIndex(stripParens(element.AsElementAccessExpression().ArgumentExpression)) || isWrittenReference(element) {
      only = false
      return
    }
    reads = true
  })
  return reads && only
}

func init() {
  Register(unicornNoForLoop{})
}
