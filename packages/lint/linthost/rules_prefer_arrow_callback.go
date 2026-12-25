// preferArrowCallback: a `function() { … }` expression passed as a
// callback argument predates ES2015 arrow functions. The arrow form is
// shorter, captures `this` lexically (the usual intent for a callback),
// and avoids the named-binding hoisting of `function` expressions.
// https://eslint.org/docs/latest/rules/prefer-arrow-callback
//
// AST-only: visit every `FunctionExpression` and check whether it is an
// argument of a call, also behind `||`, `&&`, `??`, `? :` or `.bind(…)`.
// A few shapes are skipped because converting them would change
// behaviour:
//
//   - generators (`function* () {}`) cannot be arrows at all.
//   - bodies that read `this` or `arguments` rely on the function
//     expression's own binding; an arrow would capture the surrounding
//     binding instead. `.bind(this)` asks for exactly that `this`.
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
  return []shimast.Kind{shimast.KindFunctionExpression}
}
func (preferArrowCallback) Check(ctx *Context, node *shimast.Node) {
  isCallback, bindsThis := callbackPosition(node)
  if isCallback && canBecomeArrow(ctx, node, bindsThis) {
    ctx.Report(node, "Unexpected function expression. Use an arrow function instead.")
  }
}

// callbackPosition reports whether the value of a function expression is an
// argument of a call, and whether the innermost `.bind(…)` around it is
// `.bind(this)`.
func callbackPosition(fn *shimast.Node) (isCallback, bindsThis bool) {
  bound := false
  for node, parent := fn, fn.Parent; parent != nil; node, parent = parent, parent.Parent {
    switch parent.Kind {
    case shimast.KindParenthesizedExpression, shimast.KindConditionalExpression:
    case shimast.KindBinaryExpression:
      switch parent.AsBinaryExpression().OperatorToken.Kind {
      case shimast.KindBarBarToken, shimast.KindAmpersandAmpersandToken, shimast.KindQuestionQuestionToken:
      default:
        return false, false
      }
    case shimast.KindPropertyAccessExpression:
      call := callOfFunction(parent)
      if call == nil || identifierText(parent.Name()) != "bind" {
        return false, false
      }
      if !bound {
        bound = true
        arguments := call.Arguments()
        bindsThis = len(arguments) == 1 && stripParens(arguments[0]).Kind == shimast.KindThisKeyword
      }
      parent = call
    case shimast.KindCallExpression, shimast.KindNewExpression:
      return parent.Expression() != node, bindsThis
    default:
      return false, false
    }
  }
  return false, false
}

// canBecomeArrow reports whether `fn` (a FunctionExpression) can be
// converted to an arrow without changing observable behaviour. The
// function must not be a generator and must not read its own
// `arguments`, `new.target` or, unless it is bound to the `this` around
// it, `this`, also not from a nested arrow function, which shares them.
// No nested function may use its inner name either, a self-recursion
// handle that an arrow cannot reproduce.
func canBecomeArrow(ctx *Context, fn *shimast.Node, bindsThis bool) bool {
  expr := fn.AsFunctionExpression()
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
      return own && !bindsThis
    case shimast.KindMetaProperty:
      return own && node.AsMetaProperty().KeywordToken == shimast.KindNewKeyword
    case shimast.KindIdentifier:
      text := identifierText(node)
      isArguments := own && text == "arguments"
      if !isArguments && (innerName == "" || text != innerName) ||
        !isValueReference(node) && node.Parent.Kind != shimast.KindTypeQuery {
        return false
      }
      binding := lexicalScopesOf(ctx, node).bindingOf(node)
      if isArguments {
        // A parameter or variable of that name replaces the implicit one.
        return binding == nil || !nodeHolds(fn, binding.declaration)
      }
      return binding != nil && binding.declaration == fn
    }
    if !isFunctionLikeKind(node) || node.Kind == shimast.KindArrowFunction {
      return node.ForEachChild(func(child *shimast.Node) bool { return uses(child, own) })
    }
    return node.ForEachChild(func(child *shimast.Node) bool {
      // The code around a nested function evaluates its decorators and its
      // computed name.
      if child.Kind == shimast.KindDecorator || child.Kind == shimast.KindComputedPropertyName {
        return uses(child, own)
      }
      // The rest can use nothing but the name. Without one, nested callbacks
      // are not read again for each callback around them.
      return innerName != "" && uses(child, false)
    })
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
