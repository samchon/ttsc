// maxLinesPerFunction: a function that spans many lines is hard to scan
// and almost always benefits from extraction. ESLint's default is
// `{ max: 50 }`, which @ttsc/lint mirrors as the only built-in threshold
// (option-decoding is deferred). The line-span is measured from the first
// line of the function to its last, parameters included, so the count
// reflects the real footprint a reader sees in the source — including
// blank lines and comments. A function called where it stands is left out.
// https://eslint.org/docs/latest/rules/max-lines-per-function
package linthost

import (
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// maxLinesPerFunctionLimit is the line-span ceiling. Above this value
// the rule fires. Mirrors the ESLint default and matches the threshold
// documented in the README and website MDX.
const maxLinesPerFunctionLimit = 50

type maxLinesPerFunction struct{}

func (maxLinesPerFunction) Name() string { return "max-lines-per-function" }
func (maxLinesPerFunction) Visits() []shimast.Kind {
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
func (maxLinesPerFunction) Check(ctx *Context, node *shimast.Node) {
  if node == nil || ctx == nil || ctx.File == nil {
    return
  }
  if node.Body() == nil || isCalledWhereItStands(node) {
    return
  }
  startLine := shimscanner.GetECMALineOfPosition(ctx.File, shimscanner.SkipTrivia(ctx.File.Text(), node.Pos()))
  endLine := shimscanner.GetECMALineOfPosition(ctx.File, node.End())
  lines := endLine - startLine + 1
  if lines > maxLinesPerFunctionLimit {
    ctx.Report(node, fmt.Sprintf("Function has too many lines (%d). Maximum allowed is %d.", lines, maxLinesPerFunctionLimit))
  }
}

// isCalledWhereItStands reports whether node is the callee of a call, as in
// `(function () {})()`. Such a function wraps the code around it, so ESLint
// leaves it out by default.
func isCalledWhereItStands(node *shimast.Node) bool {
  callee := node
  for callee.Parent != nil && callee.Parent.Kind == shimast.KindParenthesizedExpression {
    callee = callee.Parent
  }
  return callee.Parent != nil && callee.Parent.Kind == shimast.KindCallExpression &&
    callee.Parent.AsCallExpression().Expression == callee
}

func init() {
  Register(maxLinesPerFunction{})
}
