// unicorn/no-for-loop: the classic `for (let i = 0; i < arr.length; i++)`
// pattern is an index-based array walk that has a direct `for…of`
// translation. The index variable, the length re-read, and the manual
// increment are all incidental bookkeeping the language now expresses
// with one keyword; `arr.entries()` gives the index where the body needs it.
//
// The rule matches a `let i = 0` initializer, an `i < arr.length` condition in
// either order, an increment by one and a block as body. The initializer may
// keep the length, as `let i = 0, n = arr.length`. The rule reports only a loop
// that `for…of` can replace: the body reads `arr[i]`, uses the array for nothing
// else and assigns neither the element, the index nor the kept length. A name
// that stands for a primitive or an object literal is no array; the types are
// not asked.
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
  index, length, array := unicornLoopVariables(stmt.Initializer)
  if index == nil || !unicornCountsUp(stmt.Incrementor, index, length) {
    return
  }
  limit := unicornLoopLimit(stmt.Condition, index)
  if length == nil {
    array = unicornLengthOwner(limit)
  } else if identifierText(limit) != identifierText(length) {
    return
  }
  if array == nil {
    return
  }
  if _, _, primitive := constantValue(ctx, array); primitive || tracedValue(ctx, array).Kind == shimast.KindObjectLiteralExpression {
    return
  }
  if unicornOnlyReadsElements(ctx, stmt.Statement, array, index, length) {
    ctx.Report(node, "Use `for…of` over an index-based `for` loop over an array.")
  }
}

// unicornLoopVariables returns the index that an initializer such as `let i = 0`
// or `let i = 0, n = array.length` declares, with the name of the length and the
// array it was taken from. Any other initializer has no index.
func unicornLoopVariables(initializer *shimast.Node) (index, length, array *shimast.Node) {
  if initializer.Kind != shimast.KindVariableDeclarationList {
    return nil, nil, nil
  }
  declarations := initializer.AsVariableDeclarationList().Declarations.Nodes
  if len(declarations) == 0 || len(declarations) > 2 {
    return nil, nil, nil
  }
  index = declarations[0].Name()
  if index.Kind != shimast.KindIdentifier || numericLiteralText(stripParens(declarations[0].Initializer())) != "0" {
    return nil, nil, nil
  }
  if len(declarations) == 2 {
    length, array = declarations[1].Name(), unicornLengthOwner(stripParens(declarations[1].Initializer()))
    if length.Kind != shimast.KindIdentifier || array == nil {
      return nil, nil, nil
    }
  }
  return index, length, array
}

// unicornLoopLimit returns what the condition holds the index below: `limit` in
// `i < limit` and `limit > i`, or nil.
func unicornLoopLimit(condition, index *shimast.Node) *shimast.Node {
  node := stripParens(condition)
  if node.Kind != shimast.KindBinaryExpression {
    return nil
  }
  comparison := node.AsBinaryExpression()
  lesser, greater := stripParens(comparison.Left), stripParens(comparison.Right)
  switch comparison.OperatorToken.Kind {
  case shimast.KindLessThanToken:
  case shimast.KindGreaterThanToken:
    lesser, greater = greater, lesser
  default:
    return nil
  }
  if identifierText(lesser) != identifierText(index) {
    return nil
  }
  return greater
}

// unicornLengthOwner returns the name `array` of `array.length`, or nil.
func unicornLengthOwner(node *shimast.Node) *shimast.Node {
  if node == nil || node.Kind != shimast.KindPropertyAccessExpression || identifierText(node.Name()) != "length" {
    return nil
  }
  if array := stripParens(node.Expression()); array.Kind == shimast.KindIdentifier {
    return array
  }
  return nil
}

// unicornCountsUp reports whether the incrementor adds one to the index. It may
// also read the length that the loop keeps, as `i++, n` does.
func unicornCountsUp(incrementor, index, length *shimast.Node) bool {
  node, name := stripParens(incrementor), identifierText(index)
  if length != nil && node.Kind == shimast.KindBinaryExpression {
    if sequence := node.AsBinaryExpression(); sequence.OperatorToken.Kind == shimast.KindCommaToken {
      first, second, kept := stripParens(sequence.Left), stripParens(sequence.Right), identifierText(length)
      return isCounterIncrement(first, name) && identifierText(second) == kept ||
        isCounterIncrement(second, name) && identifierText(first) == kept
    }
  }
  return isCounterIncrement(node, name)
}

// unicornOnlyReadsElements reports whether body reads `array[index]`, touches
// the array in no other way and assigns neither the index nor the length that
// the loop keeps, which is nil for a loop without one.
// A declaration in the body that takes one of the names is another variable.
func unicornOnlyReadsElements(ctx *Context, body, array, index, length *shimast.Node) bool {
  scopes := lexicalScopesOf(ctx, array)
  arrayBinding, indexBinding := scopes.bindingOf(array), scopes.bindingOf(index)
  readsIndex := func(node *shimast.Node) bool {
    return identifierText(node) == identifierText(index) && scopes.bindingOf(node) == indexBinding
  }
  var lengthBinding *lexicalBinding
  if length != nil {
    lengthBinding = scopes.bindingOf(length)
  }
  reads, only := false, true
  walkDescendants(body, func(node *shimast.Node) {
    if !only || node.Kind != shimast.KindIdentifier || !namesValue(node) {
      return
    }
    if readsIndex(node) {
      only = !isWrittenReference(node)
      return
    }
    if length != nil && identifierText(node) == identifierText(length) && scopes.bindingOf(node) == lengthBinding {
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
