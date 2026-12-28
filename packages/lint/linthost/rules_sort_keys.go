// sortKeys reports object literal keys that are not in ascending order. Each
// offending key is one finding; the static key before it is the baseline.
//
// A spread resets the baseline. A computed key takes part when it is a literal,
// as in `["a"]`. Any other computed key is skipped and keeps the baseline; ESLint
// compares `[name]` by its spelling, which tells nothing about the key.
//
// https://eslint.org/docs/latest/rules/sort-keys
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type sortKeys struct{}

func (sortKeys) Name() string           { return "sort-keys" }
func (sortKeys) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindObjectLiteralExpression} }
func (sortKeys) Check(ctx *Context, node *shimast.Node) {
  obj := node.AsObjectLiteralExpression()
  if obj == nil || obj.Properties == nil || isDestructuringAssignmentTarget(node) {
    return
  }
  previous, hasPrevious := "", false
  for _, prop := range obj.Properties.Nodes {
    if prop == nil {
      continue
    }
    if prop.Kind == shimast.KindSpreadAssignment {
      hasPrevious = false
      continue
    }
    key, static := staticPropertyName(prop.Name())
    if !static {
      continue
    }
    if hasPrevious && compareUTF16(key, previous) < 0 {
      ctx.Report(prop, "Expected object keys to be in ascending order. '"+key+"' should be before '"+previous+"'.")
    }
    previous, hasPrevious = key, true
  }
}

func init() {
  Register(sortKeys{})
}
