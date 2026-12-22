// preferArrowCallback: a `function() { … }` expression passed as a
// callback argument predates ES2015 arrow functions. The arrow form is
// shorter, captures `this` lexically (the usual intent for a callback),
// and avoids the named-binding hoisting of `function` expressions.
// https://eslint.org/docs/latest/rules/prefer-arrow-callback
//
// AST-only: visit every `CallExpression`/`NewExpression` and check
// whether any of its arguments is a `FunctionExpression`. A few shapes
// are skipped because converting them would change behaviour:
//
//   - generators (`function* () {}`) cannot be arrows at all.
//   - bodies that read `this` or `arguments` rely on the function
//     expression's own binding; an arrow would capture the surrounding
//     binding instead.
//   - functions immediately followed by `.bind(…)` opt the caller into
//     an explicit `this` binding that an arrow cannot honour.
//
// Named function expressions (`function name() { … }`) still flag —
// ESLint's default `allowNamedFunctions` is `false` — but a body that
// references the function's own name through the inner binding is left
// alone so the recursion stays valid.
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type preferArrowCallback struct{}

func (preferArrowCallback) Name() string { return "prefer-arrow-callback" }
func (preferArrowCallback) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression, shimast.KindNewExpression}
}
func (preferArrowCallback) Check(ctx *Context, node *shimast.Node) {
  args := callArgumentsList(node)
  if args == nil {
    return
  }
  for _, arg := range args.Nodes {
    fn := stripParens(arg)
    if fn == nil || fn.Kind != shimast.KindFunctionExpression {
      continue
    }
    if !preferArrowCallbackEligible(fn) {
      continue
    }
    ctx.Report(fn, "Unexpected function expression. Use an arrow function instead.")
  }
}

// callArgumentsList returns the argument NodeList of a CallExpression or
// NewExpression, or nil when the node either lacks arguments or is not a
// call/new shape.
func callArgumentsList(node *shimast.Node) *shimast.NodeList {
  switch node.Kind {
  case shimast.KindCallExpression:
    call := node.AsCallExpression()
    if call == nil {
      return nil
    }
    return call.Arguments
  case shimast.KindNewExpression:
    newExpr := node.AsNewExpression()
    if newExpr == nil {
      return nil
    }
    return newExpr.Arguments
  }
  return nil
}

// preferArrowCallbackEligible reports whether `fn` (a FunctionExpression)
// can be converted to an arrow without changing observable behaviour.
// The function must not be a generator and must not read its own `this`,
// `arguments` or `new.target`, also not from a nested arrow function, which
// shares them. No nested function may use its inner name either, a
// self-recursion handle that an arrow cannot reproduce.
func preferArrowCallbackEligible(fn *shimast.Node) bool {
  expr := fn.AsFunctionExpression()
  if expr == nil {
    return false
  }
  if expr.AsteriskToken != nil {
    return false
  }
  innerName := identifierText(expr.Name())
  // uses walks one node. own is false inside a nested function that has its own
  // `this`, `arguments` and `new.target`; the name stays in scope there.
  var uses func(node *shimast.Node, own bool) bool
  uses = func(node *shimast.Node, own bool) bool {
    switch node.Kind {
    case shimast.KindThisKeyword:
      return own
    case shimast.KindMetaProperty:
      return own && node.AsMetaProperty().KeywordToken == shimast.KindNewKeyword
    case shimast.KindIdentifier:
      if parent := node.Parent; parent.Kind == shimast.KindPropertyAccessExpression && parent.Name() == node {
        return false // `a.arguments` is an unrelated member.
      }
      text := identifierText(node)
      return own && text == "arguments" || innerName != "" && text == innerName
    }
    if isFunctionLikeKind(node) && node.Kind != shimast.KindArrowFunction {
      own = false
    }
    return node.ForEachChild(func(child *shimast.Node) bool { return uses(child, own) })
  }
  for _, parameter := range fn.Parameters() {
    // A declared `this` parameter has no counterpart in an arrow.
    if identifierText(parameter.Name()) == "this" || uses(parameter, true) {
      return false
    }
  }
  return expr.Body == nil || !uses(expr.Body, true)
}

func init() {
  Register(preferArrowCallback{})
}
