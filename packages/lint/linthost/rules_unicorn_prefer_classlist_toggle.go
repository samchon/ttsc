// unicorn/prefer-classlist-toggle: an `if (cond) el.classList.add(name)
// else el.classList.remove(name)` block can be collapsed into a single
// `el.classList.toggle(name, cond)` call. The toggle form is shorter,
// avoids accidental drift between the two branches, and matches the
// spec-blessed shape for conditional class management.
//
// AST-only: visit `IfStatement` and `ConditionalExpression`, and match when
// both branches are a single `X.classList.add(arg)` and
// `X.classList.remove(arg)` (in either order), with the same `X.classList` and
// the same argument. `X.classList[a ? "add" : "remove"](arg)` makes the same
// choice inside one call, and the call is reported. Element and argument have to be
// references that read the same twice, so the branches `next().classList.add(a)`
// and `next().classList.remove(a)` pass. So do a spread, which `toggle` has no
// place for, and an optional `classList?.add`.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-classlist-toggle.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferClasslistToggle struct{}

func (unicornPreferClasslistToggle) Name() string { return "unicorn/prefer-classlist-toggle" }
func (unicornPreferClasslistToggle) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindIfStatement, shimast.KindConditionalExpression, shimast.KindCallExpression}
}
func (unicornPreferClasslistToggle) Check(ctx *Context, node *shimast.Node) {
  if node.Kind == shimast.KindCallExpression {
    if unicornChoosesClasslistMethod(node) {
      ctx.Report(node, "Prefer `classList.toggle(name, condition)` over choosing between `add` and `remove`.")
    }
    return
  }
  var thenCall, elseCall *shimast.Node
  if node.Kind == shimast.KindConditionalExpression {
    conditional := node.AsConditionalExpression()
    thenCall, elseCall = classlistToggleCall(conditional.WhenTrue), classlistToggleCall(conditional.WhenFalse)
  } else {
    stmt := node.AsIfStatement()
    thenCall, elseCall = classlistToggleSingleCall(stmt.ThenStatement), classlistToggleSingleCall(stmt.ElseStatement)
  }
  if thenCall == nil || elseCall == nil {
    return
  }
  thenMethod, thenReceiver, thenArg := classlistAddRemoveParts(thenCall)
  elseMethod, elseReceiver, elseArg := classlistAddRemoveParts(elseCall)
  if thenMethod == "" || elseMethod == "" {
    return
  }
  // One branch must be `add`, the other `remove` — order does not
  // matter; the toggle rewrite is symmetric.
  if !((thenMethod == "add" && elseMethod == "remove") ||
    (thenMethod == "remove" && elseMethod == "add")) {
    return
  }
  if !sameReferenceExpression(thenReceiver, elseReceiver) || !sameReferenceExpression(thenArg, elseArg) {
    return
  }
  ctx.Report(node, "Prefer `classList.toggle(name, condition)` over manual `add`/`remove` branches.")
}

// unicornChoosesClasslistMethod reports whether call is
// `X.classList[a ? "add" : "remove"](arg)`, in either order.
func unicornChoosesClasslistMethod(call *shimast.Node) bool {
  callee, arguments := stripParens(call.Expression()), call.Arguments()
  if callee.Kind != shimast.KindElementAccessExpression || len(arguments) != 1 ||
    arguments[0].Kind == shimast.KindSpreadElement || hasQuestionDot(call) || hasQuestionDot(callee) {
    return false
  }
  method := stripParens(callee.AsElementAccessExpression().ArgumentExpression)
  _, name, ok := propertyAccessParts(callee.Expression())
  if !ok || name != "classList" || method == nil || method.Kind != shimast.KindConditionalExpression {
    return false
  }
  choice := method.AsConditionalExpression()
  first, second := stringLiteralText(stripParens(choice.WhenTrue)), stringLiteralText(stripParens(choice.WhenFalse))
  return first == "add" && second == "remove" || first == "remove" && second == "add"
}

// classlistToggleSingleCall returns the single CallExpression inside a
// then/else branch — accepting either a bare ExpressionStatement or a
// Block wrapping exactly one ExpressionStatement. Returns nil for any
// other shape.
func classlistToggleSingleCall(branch *shimast.Node) *shimast.Node {
  if branch == nil {
    return nil
  }
  stmt := branch
  if branch.Kind == shimast.KindBlock {
    block := branch.AsBlock()
    if block == nil || block.Statements == nil || len(block.Statements.Nodes) != 1 {
      return nil
    }
    stmt = block.Statements.Nodes[0]
  }
  if stmt == nil || stmt.Kind != shimast.KindExpressionStatement {
    return nil
  }
  return classlistToggleCall(stmt.Expression())
}

func classlistToggleCall(expression *shimast.Node) *shimast.Node {
  if call := stripParens(expression); call.Kind == shimast.KindCallExpression {
    return call
  }
  return nil
}

// classlistAddRemoveParts pulls (method, receiver, arg) out of a
// `X.classList.add(arg)` / `X.classList.remove(arg)` call, where
// `receiver` is the `X.classList` chain (the property-access expression
// node) and `arg` is the single argument. Returns ("", nil, nil) for
// any other shape.
func classlistAddRemoveParts(call *shimast.Node) (string, *shimast.Node, *shimast.Node) {
  ce := call.AsCallExpression()
  if ce == nil || ce.Expression == nil || ce.Arguments == nil || len(ce.Arguments.Nodes) != 1 {
    return "", nil, nil
  }
  if ce.Expression.Kind != shimast.KindPropertyAccessExpression ||
    hasQuestionDot(ce.Expression) || hasQuestionDot(call) {
    return "", nil, nil
  }
  access := ce.Expression.AsPropertyAccessExpression()
  if access == nil {
    return "", nil, nil
  }
  method := identifierText(access.Name())
  if method != "add" && method != "remove" {
    return "", nil, nil
  }
  receiver := access.Expression
  if receiver == nil || receiver.Kind != shimast.KindPropertyAccessExpression {
    return "", nil, nil
  }
  receiverAccess := receiver.AsPropertyAccessExpression()
  if receiverAccess == nil || identifierText(receiverAccess.Name()) != "classList" {
    return "", nil, nil
  }
  return method, receiver, ce.Arguments.Nodes[0]
}

func init() {
  Register(unicornPreferClasslistToggle{})
}
