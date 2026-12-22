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
    key, static := sortKeysName(prop.Name())
    if !static {
      continue
    }
    if hasPrevious && regexUTF16Less(key, previous) {
      ctx.Report(prop, "Expected object keys to be in ascending order. '"+key+"' should be before '"+previous+"'.")
    }
    previous, hasPrevious = key, true
  }
}

// sortKeysName returns the text of a property name and whether it is static.
func sortKeysName(name *shimast.Node) (string, bool) {
  if name == nil {
    return "", false
  }
  if name.Kind == shimast.KindIdentifier {
    return identifierText(name), true
  }
  if name.Kind == shimast.KindComputedPropertyName {
    name = stripParens(name.AsComputedPropertyName().Expression)
    if name == nil {
      return "", false
    }
  }
  switch name.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return stringLiteralText(name), true
  case shimast.KindNumericLiteral, shimast.KindBigIntLiteral:
    return numericLiteralText(name), true
  case shimast.KindNullKeyword:
    return "null", true
  case shimast.KindTrueKeyword:
    return "true", true
  case shimast.KindFalseKeyword:
    return "false", true
  }
  return "", false
}

func init() {
  Register(sortKeys{})
}
