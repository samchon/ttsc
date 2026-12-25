// preferDestructuring: a variable declaration whose initializer is a
// single property or index access (`const a = obj.a;`, `const x =
// arr[0];`) is just longhand for the destructuring form (`const { a }
// = obj;`, `const [x] = arr;`). The destructuring form reads at the
// site as "extracts this from that", names the source object once, and
// scales to multi-field extraction without retyping the receiver.
// https://eslint.org/docs/latest/rules/prefer-destructuring
//
// AST-only: each visited `VariableDeclaration` and plain assignment is
// checked for a value that destructuring would replace verbatim:
//
//   - `obj.<name>` where the variable name matches `<name>`
//   - `arr[<n>]` where `<n>` is an array index
//
// Computed string-literal access (`obj["a"]`) is skipped — that idiom
// is usually deliberate (e.g. key with hyphens or reserved-word
// keys). The receiver must be a plain identifier or property access;
// ESLint also flags a call (`const a = f().a`), which this rule leaves
// alone because the member names the one result that is wanted.
package linthost

import (
  "fmt"
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type preferDestructuring struct{}

func (preferDestructuring) Name() string { return "prefer-destructuring" }
func (preferDestructuring) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVariableDeclaration, shimast.KindBinaryExpression}
}
func (preferDestructuring) Check(ctx *Context, node *shimast.Node) {
  var target, value *shimast.Node
  objectForm, arrayForm := "({ %s } = obj)", "[%s] = arr"
  if node.Kind == shimast.KindBinaryExpression {
    assignment := node.AsBinaryExpression()
    if assignment.OperatorToken.Kind != shimast.KindEqualsToken || isDestructuringDefaultAssignment(node) {
      return
    }
    target, value = stripParens(assignment.Left), assignment.Right
  } else {
    // `using` accepts no pattern.
    if node.Parent != nil && node.Parent.Flags&shimast.NodeFlagsUsing != 0 {
      return
    }
    objectForm, arrayForm = "const { %s } = obj", "const [%s] = arr"
    target, value = node.Name(), node.Initializer()
  }
  if value == nil || target == nil {
    return
  }
  // Destructuring already happens on `const { a } = obj;`. Beside a name, an
  // array pattern can fill a member: `[a.b] = arr`.
  switch target.Kind {
  case shimast.KindIdentifier, shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
  default:
    return
  }
  init := stripParens(value)
  // An optional chain may yield undefined, which a pattern refuses to read.
  if init == nil || init.Flags&shimast.NodeFlagsOptionalChain != 0 {
    return
  }
  switch init.Kind {
  case shimast.KindPropertyAccessExpression:
    access := init.AsPropertyAccessExpression()
    if access == nil || access.Expression == nil || !preferDestructuringSimpleReceiver(access.Expression) {
      return
    }
    propName := access.Name()
    if propName == nil || propName.Kind != shimast.KindIdentifier {
      return
    }
    if identifierText(propName) != identifierText(target) {
      return
    }
    ctx.Report(node, "Use object destructuring (`"+fmt.Sprintf(objectForm, identifierText(target))+"`).")
  case shimast.KindElementAccessExpression:
    access := init.AsElementAccessExpression()
    if access == nil || access.Expression == nil || access.ArgumentExpression == nil {
      return
    }
    if !preferDestructuringSimpleReceiver(access.Expression) {
      return
    }
    // Only numeric-literal index — array destructuring.
    idx := stripParens(access.ArgumentExpression)
    if idx == nil || idx.Kind != shimast.KindNumericLiteral || !isArrayIndex(idx) {
      return
    }
    // A pattern skips each earlier element by a comma. Beyond a few of them it
    // is no longer an example.
    index, err := strconv.Atoi(numericLiteralText(idx))
    if err != nil || index > 3 {
      ctx.Report(node, "Use array destructuring.")
      return
    }
    element := strings.Repeat(", ", index) + nodeText(ctx.File, target)
    ctx.Report(node, "Use array destructuring (`"+fmt.Sprintf(arrayForm, element)+"`).")
  }
}

func preferDestructuringSimpleReceiver(node *shimast.Node) bool {
  n := stripParens(node)
  if n == nil {
    return false
  }
  switch n.Kind {
  case shimast.KindIdentifier,
    shimast.KindThisKeyword,
    shimast.KindPropertyAccessExpression:
    return true
  }
  return false
}

func init() {
  Register(preferDestructuring{})
}
