// maxStatements: a function whose body contains too many statements is
// almost always doing more than one job. Splitting it into smaller
// helpers usually improves both readability and testability. ESLint's
// default is `{ max: 10 }`, which @ttsc/lint mirrors as the only
// built-in threshold (option-decoding is deferred). The statements of
// every block in the function count, those of an `if` or a loop
// included. A nested function-like declaration contributes exactly one
// statement (itself) regardless of how many statements it internally
// contains, and so does a class with static blocks.
// https://eslint.org/docs/latest/rules/max-statements
package linthost

import (
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// maxStatementsLimit is the statement-count ceiling. Above this value
// the rule fires. Mirrors the ESLint default and matches the threshold
// documented in the README and website MDX.
const maxStatementsLimit = 10

type maxStatements struct{}

func (maxStatements) Name() string { return "max-statements" }
func (maxStatements) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindMethodDeclaration,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
    shimast.KindConstructor,
  }
}
func (maxStatements) Check(ctx *Context, node *shimast.Node) {
  if node == nil {
    return
  }
  body := node.Body()
  if body == nil || body.Kind != shimast.KindBlock {
    return
  }
  count := 0
  var walk func(*shimast.Node) bool
  walk = func(child *shimast.Node) bool {
    if isFunctionLikeKind(child) || child.Kind == shimast.KindClassStaticBlockDeclaration {
      return false
    }
    if child.Kind == shimast.KindBlock {
      count += len(child.Statements())
    }
    child.ForEachChild(walk)
    return false
  }
  walk(body)
  if count > maxStatementsLimit {
    ctx.Report(node, fmt.Sprintf("Function has too many statements (%d). Maximum allowed is %d.", count, maxStatementsLimit))
  }
}

func init() {
  Register(maxStatements{})
}
