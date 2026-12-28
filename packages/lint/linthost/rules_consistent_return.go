// consistentReturn reports a function whose `return` statements
// disagree on shape: at least one `return X;` carries a value and at
// least one bare `return;` (or implicit fall-through from the body)
// returns nothing. The resulting `T | undefined` return shape almost
// always indicates a missed branch — readers expect every caller to
// receive `T`, but a path leaks `undefined`.
// https://eslint.org/docs/latest/rules/consistent-return
//
// Conservative baseline: the walk stops at nested function-like
// boundaries so an inner closure's `return` does not get attributed
// to the surrounding function. Constructors are excluded — the
// language semantics of `return` inside `new`-invoked constructors
// are governed by `no-constructor-return` instead. Arrow functions
// with concise (expression-body) form are also excluded because they
// implicitly return their expression and have no `return` statement
// to disagree with.
package linthost

import (
  "slices"
  "unicode"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type consistentReturn struct{}

func (consistentReturn) Name() string { return "consistent-return" }
func (consistentReturn) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindMethodDeclaration,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
  }
}
func (consistentReturn) Check(ctx *Context, node *shimast.Node) {
  body := node.Body()
  if body == nil || body.Kind != shimast.KindBlock {
    return
  }
  withValue := false
  withoutValue := false
  walkConsistentReturnBody(body, func(ret *shimast.Node) {
    if ret.Expression() != nil {
      withValue = true
    } else {
      withoutValue = true
    }
  })
  if withValue && withoutValue {
    ctx.Report(node, "Function expected to either always or never specify a return value.")
    return
  }
  // A function that returns a value on at least one path but can
  // also fall through the end of its block leaks an implicit
  // `undefined`. Flag it the same as the explicit mix above.
  if withValue && !isConstructorFunction(node) && statementListCompletion(body.Statements()).normal {
    ctx.Report(node, "Function expected to either always or never specify a return value.")
  }
}

// isConstructorFunction reports whether a function is meant for `new`, which
// supplies the result where its body ends: its own name starts with a capital.
func isConstructorFunction(node *shimast.Node) bool {
  if node.Kind != shimast.KindFunctionDeclaration && node.Kind != shimast.KindFunctionExpression {
    return false
  }
  first, _ := utf8.DecodeRuneInString(identifierText(node.Name()))
  return unicode.ToLower(first) != first
}

// walkConsistentReturnBody visits every `return` statement inside
// `root` without crossing nested function-like scopes. Nested
// function-likes report their own returns through their own visit.
func walkConsistentReturnBody(root *shimast.Node, visit func(*shimast.Node)) {
  walkFunctionBody(root, func(node *shimast.Node) {
    if node.Kind == shimast.KindReturnStatement {
      visit(node)
    }
  })
}

// getterMayReturnUndefined reports whether a getter body has a path that yields
// no value: a bare return, or an end that control can reach.
func getterMayReturnUndefined(body *shimast.Node) bool {
  return getterStatementCompletion(body)&(getterNormal|getterBareReturn|getterBreak|getterContinue|getterUnresolvedTransfer) != 0
}

// Getter completion keeps an undefined-producing return separate from normal
// continuation. Abrupt outcomes survive sequential composition; finally can
// replace them, while switches and loops consume unlabeled local transfers.
// A labeled transfer stays unresolved until the statement of its label. Unknown
// statement shapes remain possible normal completion.
type getterCompletion uint8

const (
  getterNormal getterCompletion = 1 << iota
  getterValueReturn
  getterBareReturn
  getterThrow
  getterBreak
  getterContinue
  getterUnresolvedTransfer
)

func getterSequenceCompletion(statements []*shimast.Node) getterCompletion {
  result := getterNormal
  for _, statement := range statements {
    if result&getterNormal == 0 {
      break
    }
    result = result&^getterNormal | getterStatementCompletion(statement)
  }
  return result
}

func getterStatementCompletion(stmt *shimast.Node) getterCompletion {
  if stmt == nil {
    return getterNormal
  }
  switch stmt.Kind {
  case shimast.KindReturnStatement:
    if ret := stmt.AsReturnStatement(); ret != nil && ret.Expression != nil {
      return getterValueReturn
    }
    return getterBareReturn
  case shimast.KindThrowStatement:
    return getterThrow
  case shimast.KindBreakStatement:
    if branch := stmt.AsBreakStatement(); branch != nil && branch.Label != nil {
      return getterUnresolvedTransfer
    }
    return getterBreak
  case shimast.KindContinueStatement:
    if branch := stmt.AsContinueStatement(); branch != nil && branch.Label != nil {
      return getterUnresolvedTransfer
    }
    return getterContinue
  case shimast.KindBlock:
    return getterSequenceCompletion(stmt.Statements())
  case shimast.KindLabeledStatement:
    return getterLabeledCompletion(stmt.AsLabeledStatement())
  case shimast.KindIfStatement:
    branch := stmt.AsIfStatement()
    switch stripParens(branch.Expression).Kind {
    case shimast.KindTrueKeyword:
      return getterStatementCompletion(branch.ThenStatement)
    case shimast.KindFalseKeyword:
      return getterStatementCompletion(branch.ElseStatement)
    }
    return getterStatementCompletion(branch.ThenStatement) | getterStatementCompletion(branch.ElseStatement)
  case shimast.KindSwitchStatement:
    return getterSwitchCompletion(stmt)
  case shimast.KindTryStatement:
    block := stmt.AsTryStatement()
    result := getterStatementCompletion(block.TryBlock)
    if block.CatchClause != nil {
      // Calls and expressions can throw even without an explicit throw node.
      result = result&^getterThrow | getterStatementCompletion(block.CatchClause.AsCatchClause().Block)
    }
    if block.FinallyBlock != nil && result != 0 {
      final := getterStatementCompletion(block.FinallyBlock)
      if final&getterNormal == 0 {
        return final
      }
      return result | final&^getterNormal
    }
    return result
  case shimast.KindWhileStatement:
    loop := stmt.AsWhileStatement()
    if loop != nil {
      if condition := stripParens(loop.Expression); condition != nil && condition.Kind == shimast.KindFalseKeyword {
        return getterNormal
      }
      return getterLoopCompletion(loop.Statement, isConstantTrue(loop.Expression), false)
    }
  case shimast.KindDoStatement:
    loop := stmt.AsDoStatement()
    if loop != nil {
      return getterLoopCompletion(loop.Statement, isConstantTrue(loop.Expression), true)
    }
  case shimast.KindForStatement:
    loop := stmt.AsForStatement()
    if loop != nil {
      if condition := stripParens(loop.Condition); condition != nil && condition.Kind == shimast.KindFalseKeyword {
        return getterNormal
      }
      return getterLoopCompletion(loop.Statement, loop.Condition == nil || isConstantTrue(loop.Condition), false)
    }
  case shimast.KindForInStatement, shimast.KindForOfStatement:
    if loop := stmt.AsForInOrOfStatement(); loop != nil {
      return getterLoopCompletion(loop.Statement, false, false)
    }
  }
  return getterNormal
}

// getterLabeledCompletion resolves the jumps that name this label. A `break`
// continues after the statement. A `continue` asks the loop's condition again,
// so it adds an end only to a `do` loop, whose body otherwise runs first.
func getterLabeledCompletion(labeled *shimast.LabeledStatement) getterCompletion {
  result := getterStatementCompletion(labeled.Statement)
  if result&getterUnresolvedTransfer == 0 {
    return result
  }
  name := identifierText(labeled.Label)
  ends, leaves := false, false
  walkFunctionBody(labeled.Statement, func(node *shimast.Node) {
    var target *shimast.Node
    switch node.Kind {
    case shimast.KindBreakStatement:
      target = node.AsBreakStatement().Label
    case shimast.KindContinueStatement:
      target = node.AsContinueStatement().Label
    }
    if target == nil {
      return
    }
    if text := identifierText(target); text != name {
      leaves = leaves || !labeledWithin(node, labeled.Statement, text)
    } else if node.Kind == shimast.KindBreakStatement {
      ends = true
    } else if labeled.Statement.Kind == shimast.KindDoStatement {
      ends = ends || !isConstantTrue(labeled.Statement.AsDoStatement().Expression)
    }
  })
  if !leaves {
    result &^= getterUnresolvedTransfer
  }
  if ends {
    result |= getterNormal
  }
  return result
}

// labeledWithin reports whether a statement between node and the root around it,
// root included, carries the label.
func labeledWithin(node, root *shimast.Node, label string) bool {
  for ; ; node = node.Parent {
    if node.Kind == shimast.KindLabeledStatement && identifierText(node.AsLabeledStatement().Label) == label {
      return true
    }
    if node == root {
      return false
    }
  }
}

func getterLoopCompletion(body *shimast.Node, endless, executesOnce bool) getterCompletion {
  result := getterStatementCompletion(body)
  normal := !endless && (!executesOnce || result&(getterNormal|getterContinue) != 0)
  if result&getterBreak != 0 {
    normal = true
  }
  result &^= getterNormal | getterBreak | getterContinue
  if normal {
    result |= getterNormal
  }
  return result
}

func getterSwitchCompletion(stmt *shimast.Node) getterCompletion {
  clauses := stmt.AsSwitchStatement().CaseBlock.AsCaseBlock().Clauses.Nodes
  result, suffix := getterCompletion(0), getterNormal
  hasDefault := false
  for _, clause := range slices.Backward(clauses) {
    hasDefault = hasDefault || clause.Kind == shimast.KindDefaultClause
    own := getterSequenceCompletion(clause.Statements())
    if own&getterNormal != 0 {
      own = own&^getterNormal | suffix
    }
    suffix = own
    result |= own
  }
  if !hasDefault || result&getterBreak != 0 {
    result |= getterNormal
  }
  return result &^ getterBreak
}

// isConstantTrue reports whether a loop condition is a literal that always
// holds, such as `true` or `1`.
func isConstantTrue(node *shimast.Node) bool {
  always, _ := literalTruthiness(node)
  return always
}

func init() {
  Register(consistentReturn{})
}
