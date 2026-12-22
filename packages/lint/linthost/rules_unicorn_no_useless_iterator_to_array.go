// unicorn/no-useless-iterator-to-array: `Iterator#toArray()` materializes
// every element into an array. Where the array is only iterated once, the
// iterator itself does: in a `for…of` loop, a spread, `yield*`, a call that
// takes an iterable, such as `new Set(…)` or `Promise.all(…)`, and before a
// method that iterators have as well, such as `some`.
//
// An array that is kept, indexed or measured is needed and left alone, and so
// is `await a.toArray()`, which belongs to an async iterator.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-useless-iterator-to-array.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoUselessIteratorToArray struct{}

func (unicornNoUselessIteratorToArray) Name() string {
  return "unicorn/no-useless-iterator-to-array"
}
func (unicornNoUselessIteratorToArray) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornNoUselessIteratorToArray) Check(ctx *Context, node *shimast.Node) {
  _, method, ok := propertyAccessParts(node.Expression())
  if !ok || method != "toArray" || len(node.Arguments()) != 0 {
    return
  }
  value := node
  for value.Parent.Kind == shimast.KindParenthesizedExpression {
    value = value.Parent
  }
  if value.Parent.Kind == shimast.KindSpreadElement || unicornIsLooped(value) || unicornTakesIterable(ctx, value) || unicornCallsIteratorMethod(value) {
    ctx.Report(node, "Don't turn an iterator into an array when iterating it directly works.")
  }
}

// unicornIsLooped reports whether a `for…of` loop or `yield*` iterates value.
func unicornIsLooped(value *shimast.Node) bool {
  switch parent := value.Parent; parent.Kind {
  case shimast.KindForOfStatement:
    statement := parent.AsForInOrOfStatement()
    return statement.Expression == value && statement.AwaitModifier == nil
  case shimast.KindYieldExpression:
    return parent.AsYieldExpression().AsteriskToken != nil
  }
  return false
}

// unicornTakesIterable reports whether value is the first argument of a
// built-in that iterates any iterable it gets.
func unicornTakesIterable(ctx *Context, value *shimast.Node) bool {
  call := value.Parent
  switch call.Kind {
  case shimast.KindNewExpression:
    arguments := call.Arguments()
    return len(arguments) == 1 && arguments[0] == value &&
      readsGlobal(ctx, call.Expression(), "Map", "Set", "WeakMap", "WeakSet",
        "BigInt64Array", "BigUint64Array", "Float16Array", "Float32Array", "Float64Array", "Int16Array", "Int32Array",
        "Int8Array", "Uint16Array", "Uint32Array", "Uint8Array", "Uint8ClampedArray") != ""
  case shimast.KindCallExpression:
    arguments := call.Arguments()
    if len(arguments) == 0 || arguments[0] != value {
      return false
    }
    return readsGlobalMember(ctx, call.Expression(), "Array", "from") ||
      len(arguments) == 1 && (unicornPromiseCombinator(ctx, call) != "" || readsGlobalMember(ctx, call.Expression(), "Object", "fromEntries"))
  }
  return false
}

// unicornCallsIteratorMethod reports whether value is the receiver of a method
// that gives the same answer on an iterator as on an array.
func unicornCallsIteratorMethod(value *shimast.Node) bool {
  receiver, method, ok := propertyAccessParts(value.Parent)
  if !ok || receiver != value || value.Parent.Parent.Kind != shimast.KindCallExpression || value.Parent.Parent.Expression() != value.Parent {
    return false
  }
  switch method {
  case "every", "find", "forEach", "reduce", "some":
    return true
  }
  return false
}

func init() {
  Register(unicornNoUselessIteratorToArray{})
}
