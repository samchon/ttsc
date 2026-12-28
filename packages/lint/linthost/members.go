// How an expression reads a member: its object, its name, and whether it stands
// in an optional chain. referenceMemberParts in ast_helpers.go takes any access
// apart; the functions here answer what most rules ask.
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// memberParts returns the object and the name of a member access. `p["catch"]`
// names the member of `p.catch` (#2971), so a caller that rewrites the source
// must not expect a dot.
func memberParts(node *shimast.Node) (*shimast.Node, string, bool) {
  node = stripParens(node)
  member, ok := referenceMemberParts(node)
  if !ok || member.private || member.staticKey == nil || *member.staticKey == "" {
    return nil, "", false
  }
  return member.object, *member.staticKey, true
}

// propertyAccessParts returns the object and the name of a member access that is
// written with a dot. A caller that rewrites the source around it needs that, and
// so do the ports of eslint-plugin-security, -react, -react-hooks, -storybook and
// -unicorn, whose rules pass over `a["b"]`.
func propertyAccessParts(node *shimast.Node) (*shimast.Node, string, bool) {
  node = stripParens(node)
  if node == nil || node.Kind != shimast.KindPropertyAccessExpression {
    return nil, "", false
  }
  prop := identifierText(node.Name())
  return node.Expression(), prop, prop != ""
}

// readsStaticMember reports whether a member access reads the public member
// called key, as `a.key` or as `a["key"]`.
func readsStaticMember(node *shimast.Node, key string) bool {
  member, ok := referenceMemberParts(node)
  return ok && !member.private && member.staticKey != nil && *member.staticKey == key
}

// callsMember reports whether call calls the member called name, as `a.name()` or
// as `a["name"]()`.
func callsMember(call *shimast.CallExpression, name string) bool {
  return readsStaticMember(stripParens(call.Expression), name)
}

// iteratesItsReceiver reports whether node calls `forEach` on the collection
// itself, not on a library that takes the collection as an argument.
func iteratesItsReceiver(node *shimast.Node) bool {
  receiver, method, ok := propertyAccessParts(node.Expression())
  if !ok || method != "forEach" {
    return false
  }
  receiver = stripParens(receiver)
  if receiver.Kind == shimast.KindIdentifier || receiver.Kind == shimast.KindPropertyAccessExpression {
    switch strings.Join(callChain(receiver), ".") {
    case "Children", "Effect", "R", "React.Children", "pIteration":
      return false
    }
  }
  return true
}

// isStaticPropertyKey reports whether the text of a key alone names one
// property: a string, a template literal without a substitution, or a number,
// also a negative one.
func isStaticPropertyKey(node *shimast.Node) bool {
  node = stripParens(node)
  switch node.Kind {
  case shimast.KindStringLiteral,
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindNumericLiteral:
    return true
  case shimast.KindPrefixUnaryExpression:
    prefix := node.AsPrefixUnaryExpression()
    operand := stripParens(prefix.Operand)
    return prefix.Operator == shimast.KindMinusToken && operand.Kind == shimast.KindNumericLiteral
  }
  return false
}

// hasQuestionDot reports whether node is an access or a call written with `?.`.
func hasQuestionDot(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindPropertyAccessExpression:
    return node.AsPropertyAccessExpression().QuestionDotToken != nil
  case shimast.KindElementAccessExpression:
    return node.AsElementAccessExpression().QuestionDotToken != nil
  case shimast.KindCallExpression:
    return node.AsCallExpression().QuestionDotToken != nil
  }
  return false
}

// containsOptionalChain reports whether node or any of its left-hand
// sub-expressions uses the optional-chaining operator (?.). It descends
// through accesses, calls and non-null assertions and stops at any other
// node kind.
func containsOptionalChain(node *shimast.Node) bool {
  for {
    switch node.Kind {
    case shimast.KindPropertyAccessExpression,
      shimast.KindElementAccessExpression,
      shimast.KindCallExpression:
      if hasQuestionDot(node) {
        return true
      }
    case shimast.KindNonNullExpression:
    default:
      return false
    }
    node = node.Expression()
  }
}
