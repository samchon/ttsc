// noUnreachable reports statements that no path reaches, because a statement
// before them in the same list never completes: a `return`, `throw`, `break` or
// `continue`, a branch or `switch` whose every path leaves, or an endless loop.
// Such code is almost always a leftover from refactoring.
//
// The lists of a file, a namespace, a block and a switch clause are read.
// Completion comes from the analysis of no-fallthrough. Function declarations
// after the end are exempt because they are hoisted above it and remain callable
// from earlier statements.
// https://eslint.org/docs/latest/rules/no-unreachable
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noUnreachable struct{}

func (noUnreachable) Name() string { return "no-unreachable" }
func (noUnreachable) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindBlock,
    shimast.KindSourceFile,
    shimast.KindModuleBlock,
    shimast.KindCaseClause,
    shimast.KindDefaultClause,
  }
}
func (noUnreachable) Check(ctx *Context, node *shimast.Node) {
  stmts := node.Statements()
  end := 0
  for end < len(stmts) && !neverCompletes(stmts[end]) {
    end++
  }
  if end+1 >= len(stmts) || insideUnreachableCode(node) {
    return
  }
  // Consecutive unreachable statements are one dead region, reported once over
  // the whole run as ESLint does; an exempt declaration ends the run.
  var run []*shimast.Node
  flush := func() {
    if len(run) == 0 {
      return
    }
    first, last := run[0], run[len(run)-1]
    run = nil
    if first == last {
      ctx.Report(first, "Unreachable code.")
      return
    }
    start, _ := tokenRange(ctx.File, first)
    _, end := tokenRange(ctx.File, last)
    if start < 0 || end < start {
      ctx.Report(first, "Unreachable code.")
      return
    }
    ctx.ReportRange(start, end, "Unreachable code.")
  }
  for _, stmt := range stmts[end+1:] {
    if isHoistableDeclaration(stmt) || isDeclarationWithoutRuntimeEffect(stmt) {
      flush()
      continue
    }
    run = append(run, stmt)
  }
  flush()
}

// neverCompletes reports whether control never continues after stmt.
func neverCompletes(stmt *shimast.Node) bool {
  return mayNeverComplete(stmt) && !statementCompletion(stmt, nil).normal
}

// mayNeverComplete is the cheap first question of neverCompletes. It rejects
// every statement whose form alone lets control continue, so the analysis runs
// only over the few that remain.
func mayNeverComplete(stmt *shimast.Node) bool {
  if stmt == nil {
    return false
  }
  switch stmt.Kind {
  case shimast.KindReturnStatement,
    shimast.KindThrowStatement,
    shimast.KindBreakStatement,
    shimast.KindContinueStatement:
    return true
  case shimast.KindBlock:
    for _, child := range stmt.Statements() {
      if mayNeverComplete(child) {
        return true
      }
    }
  case shimast.KindIfStatement:
    branch := stmt.AsIfStatement()
    return branch.ElseStatement != nil &&
      mayNeverComplete(branch.ThenStatement) && mayNeverComplete(branch.ElseStatement)
  case shimast.KindLabeledStatement:
    return mayNeverComplete(stmt.AsLabeledStatement().Statement)
  case shimast.KindWithStatement:
    return mayNeverComplete(stmt.AsWithStatement().Statement)
  case shimast.KindWhileStatement:
    return isConstantTrue(stmt.AsWhileStatement().Expression)
  case shimast.KindDoStatement:
    loop := stmt.AsDoStatement()
    return isConstantTrue(loop.Expression) || mayNeverComplete(loop.Statement)
  case shimast.KindForStatement:
    condition := stmt.AsForStatement().Condition
    return condition == nil || isConstantTrue(condition)
  case shimast.KindSwitchStatement:
    if block := stmt.AsSwitchStatement().CaseBlock; block != nil && block.AsCaseBlock().Clauses != nil {
      for _, clause := range block.AsCaseBlock().Clauses.Nodes {
        if clause.Kind == shimast.KindDefaultClause {
          return true
        }
      }
    }
  case shimast.KindTryStatement:
    try := stmt.AsTryStatement()
    return mayNeverComplete(try.TryBlock) || mayNeverComplete(try.FinallyBlock)
  }
  return false
}

// insideUnreachableCode reports whether a list around node already ended before
// it. The outer report covers node then. A function starts a path of its own.
func insideUnreachableCode(node *shimast.Node) bool {
  for child, parent := node, node.Parent; parent != nil && !isFunctionLikeKind(parent); child, parent = parent, parent.Parent {
    switch parent.Kind {
    case shimast.KindPropertyDeclaration, shimast.KindClassStaticBlockDeclaration:
      return false
    case shimast.KindBlock,
      shimast.KindSourceFile,
      shimast.KindModuleBlock,
      shimast.KindCaseClause,
      shimast.KindDefaultClause:
      for _, stmt := range parent.Statements() {
        if stmt == child {
          break
        }
        if neverCompletes(stmt) {
          return true
        }
      }
    }
  }
  return false
}

// isDeclarationWithoutRuntimeEffect reports whether `stmt` declares something
// that exists regardless of control flow and runs nothing: a `var` statement
// with no initializer (its binding hoists) and the type-only `interface` and
// `type` declarations. ESLint's no-unreachable exempts the first kind for the
// same reason, and a type declaration has no code path at all.
func isDeclarationWithoutRuntimeEffect(stmt *shimast.Node) bool {
  if stmt == nil {
    return false
  }
  switch stmt.Kind {
  case shimast.KindInterfaceDeclaration, shimast.KindTypeAliasDeclaration:
    return true
  case shimast.KindVariableStatement:
    vs := stmt.AsVariableStatement()
    if vs == nil || vs.DeclarationList == nil || !shimast.IsVar(vs.DeclarationList) {
      return false
    }
    list := vs.DeclarationList.AsVariableDeclarationList()
    if list == nil || list.Declarations == nil {
      return false
    }
    for _, declaration := range list.Declarations.Nodes {
      if declaration != nil {
        if v := declaration.AsVariableDeclaration(); v != nil && v.Initializer != nil {
          return false
        }
      }
    }
    return true
  }
  return false
}

// isHoistableDeclaration reports whether `stmt` is a declaration whose
// binding survives even when it textually follows the end. Function
// declarations hoist to the top of their containing scope, so a
// `function f() {…}` after a `return` is still callable from earlier
// statements and is not dead code in the ESLint sense.
func isHoistableDeclaration(stmt *shimast.Node) bool {
  return stmt != nil && stmt.Kind == shimast.KindFunctionDeclaration
}

func init() {
  Register(noUnreachable{})
}
