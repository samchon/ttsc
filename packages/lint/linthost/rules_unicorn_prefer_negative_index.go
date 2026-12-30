// unicorn/prefer-negative-index prefers a tail-relative spelling for the index
// arguments of slice, subarray, splice, toSpliced and at. The length must
// belong to the same structural receiver; repeated calls are excluded. slice and
// subarray take two indexes, the others one. lastIndexOf's first argument is a
// search value and splice's second a count, so neither is an index candidate.
//
// The method may be borrowed, as in Array.prototype.slice.call(xs, …),
// [].slice.apply(xs, […]) or "".slice.call(text, …). The length then belongs to
// the first argument.
//
// This is report-only style advice under ordinary built-in method semantics.
// When N exceeds the receiver length, length - N and -N can select different
// positions. Authors must check their intended bounds; the AST rule does not
// establish array length or promise equivalent results for every positive N.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-negative-index.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferNegativeIndex struct{}

func (unicornPreferNegativeIndex) Name() string { return "unicorn/prefer-negative-index" }
func (unicornPreferNegativeIndex) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferNegativeIndex) Check(ctx *Context, node *shimast.Node) {
  receiver, method, ok := propertyAccessParts(node.Expression())
  if !ok {
    return
  }
  arguments := node.Arguments()
  if method == "call" || method == "apply" {
    if receiver, method, arguments = unicornBorrowedCall(ctx, receiver, method, arguments); receiver == nil {
      return
    }
  }
  indexes := unicornIndexArguments(method)
  for index, argument := range arguments {
    if index >= indexes || argument.Kind == shimast.KindSpreadElement {
      return
    }
    if unicornCountsFromLengthOf(receiver, stripParens(argument)) {
      ctx.Report(stripParens(argument), "Use a negative index (`-N`) instead of `arr.length - N`.")
    }
  }
}

// unicornIndexArguments returns how many of the first arguments of a method are
// indexes that may be negative.
func unicornIndexArguments(method string) int {
  switch method {
  case "slice", "subarray":
    return 2
  case "splice", "toSpliced", "at":
    return 1
  }
  return 0
}

// unicornBorrowedCall reads a call or an apply of borrowed, a method taken from
// a prototype, from `[]` or from `""`. It returns the value that the method runs
// on, the method and its own arguments, or nil for another function.
func unicornBorrowedCall(ctx *Context, borrowed *shimast.Node, by string, arguments []*shimast.Node) (*shimast.Node, string, []*shimast.Node) {
  owner, method, ok := propertyAccessParts(borrowed)
  if !ok || len(arguments) == 0 || arguments[0].Kind == shimast.KindSpreadElement ||
    unicornIndexArguments(method) == 0 || !unicornLendsMethod(ctx, stripParens(owner), method) {
    return nil, "", nil
  }
  receiver, own := arguments[0], arguments[1:]
  if by == "apply" {
    if len(own) == 0 || stripParens(own[0]).Kind != shimast.KindArrayLiteralExpression {
      return nil, "", nil
    }
    own = stripParens(own[0]).AsArrayLiteralExpression().Elements.Nodes
  }
  return receiver, method, own
}

// unicornLendsMethod reports whether owner is a prototype, an empty array or an
// empty string that has the method.
func unicornLendsMethod(ctx *Context, owner *shimast.Node, method string) bool {
  switch owner.Kind {
  case shimast.KindArrayLiteralExpression:
    return len(owner.AsArrayLiteralExpression().Elements.Nodes) == 0
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return method == "slice" && stringLiteralText(owner) == ""
  }
  constructor, member, ok := propertyAccessParts(owner)
  if !ok || member != "prototype" {
    return false
  }
  switch readsGlobal(ctx, constructor, "Array", "String", "ArrayBuffer",
    "BigInt64Array", "BigUint64Array", "Float16Array", "Float32Array", "Float64Array", "Int16Array", "Int32Array",
    "Int8Array", "Uint16Array", "Uint32Array", "Uint8Array", "Uint8ClampedArray") {
  case "":
    return false
  case "Array":
    return method != "subarray"
  case "String":
    return method == "slice" || method == "at"
  case "ArrayBuffer":
    return method == "slice"
  }
  return method == "slice" || method == "subarray" || method == "at"
}

// unicornCountsFromLengthOf reports whether index is `receiver.length - N`, or
// such a difference less another number, as `receiver.length - 1 - 1`.
func unicornCountsFromLengthOf(receiver, index *shimast.Node) bool {
  if index.Kind != shimast.KindBinaryExpression {
    return false
  }
  difference := index.AsBinaryExpression()
  length, offset := stripParens(difference.Left), stripParens(difference.Right)
  if difference.OperatorToken.Kind != shimast.KindMinusToken ||
    offset.Kind != shimast.KindNumericLiteral || !unicornPreferAtIsPositiveInteger(numericLiteralText(offset)) {
    return false
  }
  if length.Kind == shimast.KindPropertyAccessExpression {
    return identifierText(length.Name()) == "length" && sameReferenceExpression(length.Expression(), receiver)
  }
  return unicornCountsFromLengthOf(receiver, length)
}

func init() {
  Register(unicornPreferNegativeIndex{})
}
