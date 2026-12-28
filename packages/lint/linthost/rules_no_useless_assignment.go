// noUselessAssignment reports an assignment whose value is immediately
// overwritten by the very next statement without an intervening read of
// the same identifier. `x = 1; x = 2;` writes the first value just to
// discard it — almost always a leftover from refactoring.
// https://eslint.org/docs/latest/rules/no-useless-assignment
//
// Conservative baseline: only the syntactically adjacent
// ExpressionStatement / ExpressionStatement pair is inspected, and only
// when both left-hand sides are bare identifiers with the same name. A right
// side that calls or waits counts as a read unless the variable stays inside the
// function. A real dead-store analysis would track reads across branches; the
// adjacent pair catches the common copy-paste case without control flow.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noUselessAssignment struct{}

func (noUselessAssignment) Name() string { return "no-useless-assignment" }
func (noUselessAssignment) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindSourceFile,
    shimast.KindBlock,
    shimast.KindModuleBlock,
    shimast.KindCaseClause,
    shimast.KindDefaultClause,
  }
}
func (noUselessAssignment) Check(ctx *Context, node *shimast.Node) {
  stmts := node.Statements()
  for i := 0; i+1 < len(stmts); i++ {
    firstName, firstAssign := plainAssignmentTarget(stmts[i])
    if firstName == "" {
      continue
    }
    secondName, _ := plainAssignmentTarget(stmts[i+1])
    if secondName != firstName {
      continue
    }
    // If the second statement's RHS reads the first target, the
    // first write is load-bearing — skip.
    if assignmentRhsReadsTarget(ctx, stmts[i+1], firstName) || otherCodeMayRead(ctx, stmts[i+1], firstName) {
      continue
    }
    ctx.Report(firstAssign, "Assignment to `"+firstName+"` is immediately overwritten without being read.")
  }
}

// plainAssignmentTarget returns the identifier name on the left-hand
// side of `stmt` when it is an `ExpressionStatement` wrapping a plain
// `<ident> = <expr>` assignment. Anything else (compound assignment,
// destructuring target, property access, non-statement) returns "".
func plainAssignmentTarget(stmt *shimast.Node) (string, *shimast.Node) {
  if stmt == nil || stmt.Kind != shimast.KindExpressionStatement {
    return "", nil
  }
  expr := stmt.AsExpressionStatement()
  if expr == nil || expr.Expression == nil {
    return "", nil
  }
  inner := stripParens(expr.Expression)
  if inner == nil || inner.Kind != shimast.KindBinaryExpression {
    return "", nil
  }
  bin := inner.AsBinaryExpression()
  if bin == nil || bin.OperatorToken == nil || bin.OperatorToken.Kind != shimast.KindEqualsToken {
    return "", nil
  }
  name := identifierText(stripParens(bin.Left))
  if name == "" {
    return "", nil
  }
  return name, stmt
}

// assignmentRhsReadsTarget reports whether the second statement's
// assignment right-hand side reads the variable it assigns to. A
// `x = x + 1` style update reads the previous value, so the prior
// assignment is not actually dead. A name that a scope of the right side
// declares anew, such as the parameter in `x = g((x) => x)`, is another variable.
func assignmentRhsReadsTarget(ctx *Context, stmt *shimast.Node, name string) bool {
  if stmt == nil || stmt.Kind != shimast.KindExpressionStatement {
    return false
  }
  expr := stmt.AsExpressionStatement()
  if expr == nil || expr.Expression == nil {
    return false
  }
  inner := stripParens(expr.Expression)
  if inner == nil || inner.Kind != shimast.KindBinaryExpression {
    return false
  }
  bin := inner.AsBinaryExpression()
  if bin == nil || bin.Right == nil {
    return false
  }
  scopes := lexicalScopesOf(ctx, stmt)
  target := scopes.bindingNamed(stmt, name)
  found := false
  var walk func(n *shimast.Node)
  walk = func(n *shimast.Node) {
    if found || n == nil {
      return
    }
    if identifierText(n) == name && namesValue(n) && scopes.bindingOf(n) == target {
      found = true
      return
    }
    n.ForEachChild(func(child *shimast.Node) bool {
      walk(child)
      return false
    })
  }
  walk(bin.Right)
  return found
}

// otherCodeMayRead reports whether evaluating the second assignment can run code
// that reads the first value. Its right side may call or wait. Then the value is
// free only when the variable belongs to the same function, no code inside that
// runs later names it, and no `try` around the pair can read it after a throw.
func otherCodeMayRead(ctx *Context, stmt *shimast.Node, name string) bool {
  runs := false
  walkFunctionBody(stmt, func(node *shimast.Node) {
    switch node.Kind {
    case shimast.KindCallExpression,
      shimast.KindNewExpression,
      shimast.KindTaggedTemplateExpression,
      shimast.KindAwaitExpression,
      shimast.KindYieldExpression:
      runs = true
    }
  })
  if !runs {
    return false
  }
  function := stmt.Parent
  for ; function != nil && !isFunctionLikeKind(function); function = function.Parent {
    if function.Kind == shimast.KindTryStatement {
      return true
    }
  }
  if function == nil {
    return true
  }
  scopes := lexicalScopesOf(ctx, stmt)
  binding := scopes.bindingNamed(stmt, name)
  if binding == nil || nearestFunction(binding.declaration) != function {
    return true
  }
  switch binding.declaration.Kind {
  case shimast.KindVariableDeclaration, shimast.KindParameter:
  default:
    return true
  }
  captured := false
  walkDescendants(function, func(node *shimast.Node) {
    captured = captured || identifierText(node) == name && namesValue(node) &&
      scopes.bindingOf(node) == binding && runsLater(node, function)
  })
  return captured
}

// runsLater reports whether node, which stands in function, belongs to code that
// another call can run: a nested function, or a field that each instance gets
// anew. A static field and a static block run where their class stands.
func runsLater(node, function *shimast.Node) bool {
  for child, owner := node, node.Parent; owner != function; child, owner = owner, owner.Parent {
    if isFunctionLikeKind(owner) || owner.Kind == shimast.KindPropertyDeclaration &&
      owner.Initializer() == child && !hasModifier(owner, shimast.KindStaticKeyword) {
      return true
    }
  }
  return false
}

func init() {
  Register(noUselessAssignment{})
}
