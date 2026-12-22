package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// noConsole: forbid `console.*` calls. This implementation models the
// default rule shape and flags every console method.
// https://eslint.org/docs/latest/rules/no-console
type noConsole struct{}

func (noConsole) Name() string           { return "no-console" }
func (noConsole) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindCallExpression} }
func (noConsole) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil {
    return
  }
  // A console the file imports or declares is another object.
  member, ok := referenceMemberParts(stripParens(call.Expression))
  if !ok || identifierText(stripParens(member.object)) != "console" ||
    codeBindsName(node, "console") {
    return
  }
  ctx.Report(node, "Unexpected console statement.")
}

// codeBindsName reports whether a scope around node gives the global name
// another value: a parameter, an import or a declaration with code. An ambient
// `declare const console` describes the global itself and does not count.
func codeBindsName(node *shimast.Node, name string) bool {
  binds := func(statements []*shimast.Node) bool {
    for _, statement := range statements {
      if statement.ModifierFlags()&shimast.ModifierFlagsAmbient == 0 &&
        statementsBindName([]*shimast.Node{statement}, name) {
        return true
      }
    }
    return false
  }
  for scope := node.Parent; scope != nil; scope = scope.Parent {
    switch {
    case scope.CanHaveStatements():
      if binds(scope.Statements()) {
        return true
      }
    case isFunctionLikeKind(scope):
      for _, parameter := range scope.Parameters() {
        for _, binding := range bindingIdentifierNodes(parameter.Name()) {
          if identifierText(binding) == name {
            return true
          }
        }
      }
    }
  }
  return false
}

func init() {
  Register(noConsole{})
}
