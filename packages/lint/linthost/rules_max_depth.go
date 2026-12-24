// maxDepth: deeply nested block statements are a readability tax — the
// reader must hold every enclosing condition or loop in mind to reason
// about the innermost statement. ESLint's default is `{ max: 4 }`, which
// @ttsc/lint mirrors as the only built-in threshold (option-decoding is
// deferred). The top level of a file counts as well. Each function and
// class static block re-starts the depth counter.
// https://eslint.org/docs/latest/rules/max-depth
package linthost

import (
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// maxDepthLimit is the block-nesting ceiling. Above this value the rule
// fires. Mirrors the ESLint default and matches the threshold documented
// in the README and website MDX.
const maxDepthLimit = 4

type maxDepth struct{}

func (maxDepth) Name() string { return "max-depth" }
func (maxDepth) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (maxDepth) Check(ctx *Context, node *shimast.Node) {
  walkMaxDepth(node, 0, ctx)
}

// walkMaxDepth descends through a file counting nested block-bearing
// statements. A function and a class static block start again at zero.
// The depth counter increments on statements whose bodies introduce a
// new block: `if`, `for`, `for-in`, `for-of`, `while`, `do-while`,
// `switch`, `try`, and `with`. An `if` directly under another one, such
// as `else if`, stays on its level, and so does a `catch` clause. When
// the depth exceeds the configured limit, a single finding is reported
// at the offending statement and the walk continues so independent
// over-limit branches each get their own diagnostic.
func walkMaxDepth(node *shimast.Node, depth int, ctx *Context) {
  if isFunctionLikeKind(node) || node.Kind == shimast.KindClassStaticBlockDeclaration {
    depth = 0
  }
  switch node.Kind {
  case shimast.KindIfStatement,
    shimast.KindForStatement,
    shimast.KindForInStatement,
    shimast.KindForOfStatement,
    shimast.KindWhileStatement,
    shimast.KindDoStatement,
    shimast.KindSwitchStatement,
    shimast.KindTryStatement,
    shimast.KindWithStatement:
    if node.Kind == shimast.KindIfStatement && node.Parent.Kind == shimast.KindIfStatement {
      break
    }
    depth++
    if depth > maxDepthLimit {
      ctx.Report(node, fmt.Sprintf("Blocks are nested too deeply (%d). Maximum allowed is %d.", depth, maxDepthLimit))
    }
  }
  node.ForEachChild(func(child *shimast.Node) bool {
    walkMaxDepth(child, depth, ctx)
    return false
  })
}

func init() {
  Register(maxDepth{})
}
