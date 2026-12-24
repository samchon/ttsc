// unicorn/no-immediate-mutation: a statement that changes a variable directly
// after its assignment belongs into the assigned value. `const a = [1];
// a.push(2);` is `const a = [1, 2];`.
//
// The rule compares each statement of a list with the one before it, which has
// to assign an array literal, an object literal or a new Set, WeakSet, Map or
// WeakMap to a plain name. It reports the changes such a value can hold from the
// start and leaves alone one that reads the variable itself.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-immediate-mutation.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoImmediateMutation struct{}

func (unicornNoImmediateMutation) Name() string { return "unicorn/no-immediate-mutation" }
func (unicornNoImmediateMutation) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindSourceFile,
    shimast.KindBlock,
    shimast.KindModuleBlock,
    shimast.KindCaseClause,
    shimast.KindDefaultClause,
  }
}
func (unicornNoImmediateMutation) Check(ctx *Context, node *shimast.Node) {
  statements := node.Statements()
  for index := 1; index < len(statements); index++ {
    if statements[index].Kind != shimast.KindExpressionStatement {
      continue
    }
    name, value := unicornAssignedValue(statements[index-1])
    if name == "" {
      continue
    }
    change := stripParens(statements[index].Expression())
    if unicornChangesFreshValue(ctx, change, name, value) {
      ctx.Report(change, "Put this change into the assigned value; it directly follows the assignment.")
    }
  }
}

// unicornAssignedValue returns the name a statement assigns last and the value
// it gives, or "" for a statement of another kind.
func unicornAssignedValue(statement *shimast.Node) (string, *shimast.Node) {
  switch statement.Kind {
  case shimast.KindVariableStatement:
    declarations := statement.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes
    if len(declarations) == 0 {
      return "", nil
    }
    last := declarations[len(declarations)-1]
    return identifierText(last.Name()), stripParens(last.Initializer())
  case shimast.KindExpressionStatement:
    expression := stripParens(statement.Expression())
    if expression.Kind != shimast.KindBinaryExpression {
      return "", nil
    }
    assignment := expression.AsBinaryExpression()
    if assignment.OperatorToken.Kind != shimast.KindEqualsToken {
      return "", nil
    }
    return identifierText(stripParens(assignment.Left)), stripParens(assignment.Right)
  }
  return "", nil
}

// unicornChangesFreshValue reports whether change adds to the variable name what
// the value just assigned to it could hold from the start.
func unicornChangesFreshValue(ctx *Context, change *shimast.Node, name string, value *shimast.Node) bool {
  if value == nil {
    return false
  }
  switch value.Kind {
  case shimast.KindArrayLiteralExpression:
    method, arguments := unicornMethodCallOn(change, name)
    return (method == "push" || method == "unshift") && len(arguments) > 0 && !unicornAnyReads(arguments, name)
  case shimast.KindObjectLiteralExpression:
    return unicornFillsObject(ctx, change, name)
  case shimast.KindNewExpression:
    created := value.AsNewExpression()
    if created.Arguments != nil && len(created.Arguments.Nodes) > 0 &&
      stripParens(created.Arguments.Nodes[0]).Kind != shimast.KindArrayLiteralExpression {
      return false
    }
    adder, count := "add", 1
    switch readsGlobal(ctx, created.Expression, "Set", "WeakSet", "Map", "WeakMap") {
    case "":
      return false
    case "Map", "WeakMap":
      adder, count = "set", 2
    }
    method, arguments := unicornMethodCallOn(change, name)
    return method == adder && len(arguments) == count && !unicornHasSpread(arguments) && !unicornAnyReads(arguments, name)
  }
  return false
}

// unicornFillsObject reports whether change is `name.key = value` or
// `Object.assign(name, …)`.
func unicornFillsObject(ctx *Context, change *shimast.Node, name string) bool {
  switch change.Kind {
  case shimast.KindBinaryExpression:
    assignment := change.AsBinaryExpression()
    target := stripParens(assignment.Left)
    member, ok := referenceMemberParts(target)
    return ok && assignment.OperatorToken.Kind == shimast.KindEqualsToken && !member.private &&
      identifierText(stripParens(member.object)) == name &&
      !unicornAnyReads([]*shimast.Node{member.dynamicKey, assignment.Right}, name)
  case shimast.KindCallExpression:
    call := change.AsCallExpression()
    if !readsGlobalMember(ctx, call.Expression, "Object", "assign") || call.Arguments == nil {
      return false
    }
    arguments := call.Arguments.Nodes
    return len(arguments) > 1 && identifierText(stripParens(arguments[0])) == name &&
      !unicornHasSpread(arguments) && !unicornAnyReads(arguments[1:], name)
  }
  return false
}

// unicornMethodCallOn returns the method that node calls on the variable name
// and the arguments, or "" when it is no such plain call.
func unicornMethodCallOn(node *shimast.Node, name string) (string, []*shimast.Node) {
  if node.Kind != shimast.KindCallExpression {
    return "", nil
  }
  call := node.AsCallExpression()
  member, ok := referenceMemberParts(stripParens(call.Expression))
  if !ok || member.optional || member.private || member.staticKey == nil || call.QuestionDotToken != nil ||
    identifierText(stripParens(member.object)) != name || call.Arguments == nil {
    return "", nil
  }
  return *member.staticKey, call.Arguments.Nodes
}

// unicornHasSpread reports whether one of the arguments is a spread.
func unicornHasSpread(arguments []*shimast.Node) bool {
  for _, argument := range arguments {
    if argument.Kind == shimast.KindSpreadElement {
      return true
    }
  }
  return false
}

// unicornAnyReads reports whether one of the nodes reads the variable name.
func unicornAnyReads(nodes []*shimast.Node, name string) bool {
  reads := false
  for _, node := range nodes {
    walkDescendants(node, func(inner *shimast.Node) {
      reads = reads || identifierText(inner) == name && isValueReference(inner)
    })
  }
  return reads
}

func init() {
  Register(unicornNoImmediateMutation{})
}
