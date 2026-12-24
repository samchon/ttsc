package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// astSelectorKindSet marks node kinds.
type astSelectorKindSet [shimast.KindCount]bool

func (s *astSelectorKindSet) has(kind shimast.Kind) bool {
  return kind >= 0 && int(kind) < len(s) && s[kind]
}

// astSelectorType is a node type of a selector, resolved when the selector is
// parsed: a name of TypeScript-Go without its Kind prefix, in any case, or the
// ESTree name of an equivalent node.
type astSelectorType struct {
  // native holds the kind of that name, which always matches.
  native astSelectorKindSet
  // alias holds the kinds an ESTree name stands for, where accepts agrees.
  alias   astSelectorKindSet
  accepts func(*shimast.Node) bool
}

func newASTSelectorType(name string) *astSelectorType {
  resolved := &astSelectorType{}
  for kind := range resolved.native {
    native := strings.TrimPrefix(shimast.Kind(kind).String(), "Kind")
    resolved.native[kind] = strings.EqualFold(native, name)
  }
  alias := astSelectorAliases[strings.ToLower(name)]
  for _, kind := range alias.kinds {
    resolved.alias[kind] = true
  }
  resolved.accepts = alias.accepts
  return resolved
}

func (t *astSelectorType) matches(node *shimast.Node) bool {
  return t.native.has(node.Kind) ||
    t.alias.has(node.Kind) && (t.accepts == nil || t.accepts(node))
}

// astSelectorCandidates returns the kinds selector can match outside of :has,
// or nil when it can match any.
func astSelectorCandidates(selector *astSelector) *astSelectorKindSet {
  switch selector.kind {
  case astSelectorNodeType:
    kinds := selector.nodeType.native
    for kind, alias := range selector.nodeType.alias {
      kinds[kind] = kinds[kind] || alias
    }
    return &kinds
  case astSelectorMatches:
    kinds := &astSelectorKindSet{}
    for _, alternative := range selector.selectors {
      kinds = astSelectorUnion(kinds, astSelectorCandidates(alternative))
    }
    return kinds
  case astSelectorCompound:
    var kinds *astSelectorKindSet
    for _, part := range selector.selectors {
      other := astSelectorCandidates(part)
      if kinds == nil || other == nil {
        if kinds == nil {
          kinds = other
        }
        continue
      }
      for kind := range kinds {
        kinds[kind] = kinds[kind] && other[kind]
      }
    }
    return kinds
  case astSelectorChild, astSelectorDescendant:
    return astSelectorCandidates(selector.right)
  case astSelectorSibling, astSelectorAdjacent:
    kinds := astSelectorCandidates(selector.right)
    if selector.left.subject {
      // The left side of these matches too, when it is the subject.
      kinds = astSelectorUnion(kinds, astSelectorCandidates(selector.left))
    }
    return kinds
  }
  return nil
}

// astSelectorUnion adds other to kinds. A nil set holds every kind.
func astSelectorUnion(kinds, other *astSelectorKindSet) *astSelectorKindSet {
  if kinds == nil || other == nil {
    return nil
  }
  for kind := range kinds {
    kinds[kind] = kinds[kind] || other[kind]
  }
  return kinds
}

// astSelectorAlias is an ESTree node type in the terms of TypeScript-Go.
type astSelectorAlias struct {
  kinds   []shimast.Kind
  accepts func(*shimast.Node) bool
}

var astSelectorAliases = map[string]astSelectorAlias{
  "program":                 {kinds: []shimast.Kind{shimast.KindSourceFile}},
  "arrowfunctionexpression": {kinds: []shimast.Kind{shimast.KindArrowFunction}},
  "objectexpression":        {kinds: []shimast.Kind{shimast.KindObjectLiteralExpression}, accepts: astSelectorIsRead},
  "arrayexpression":         {kinds: []shimast.Kind{shimast.KindArrayLiteralExpression}, accepts: astSelectorIsRead},
  "objectpattern": {
    kinds: []shimast.Kind{shimast.KindObjectBindingPattern, shimast.KindObjectLiteralExpression},
    accepts: func(node *shimast.Node) bool {
      return node.Kind == shimast.KindObjectBindingPattern || isDestructuringAssignmentTarget(node)
    },
  },
  "arraypattern": {
    kinds: []shimast.Kind{shimast.KindArrayBindingPattern, shimast.KindArrayLiteralExpression},
    accepts: func(node *shimast.Node) bool {
      return node.Kind == shimast.KindArrayBindingPattern || isDestructuringAssignmentTarget(node)
    },
  },
  "variabledeclarator": {kinds: []shimast.Kind{shimast.KindVariableDeclaration}},
  "memberexpression":   {kinds: []shimast.Kind{shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression}},
  "assignmentexpression": {
    kinds: []shimast.Kind{shimast.KindBinaryExpression},
    accepts: func(node *shimast.Node) bool {
      expression := node.AsBinaryExpression()
      return expression != nil && expression.OperatorToken != nil &&
        isAssignmentOperator(expression.OperatorToken.Kind) &&
        !isDestructuringAssignmentTarget(node)
    },
  },
  "logicalexpression": {
    kinds: []shimast.Kind{shimast.KindBinaryExpression},
    accepts: func(node *shimast.Node) bool {
      expression := node.AsBinaryExpression()
      if expression == nil || expression.OperatorToken == nil {
        return false
      }
      switch expression.OperatorToken.Kind {
      case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
        return true
      }
      return false
    },
  },
  "updateexpression": {
    kinds:   []shimast.Kind{shimast.KindPrefixUnaryExpression, shimast.KindPostfixUnaryExpression},
    accepts: astSelectorIsUpdate,
  },
  "unaryexpression": {
    kinds: []shimast.Kind{
      shimast.KindPrefixUnaryExpression,
      shimast.KindDeleteExpression,
      shimast.KindTypeOfExpression,
      shimast.KindVoidExpression,
    },
    accepts: func(node *shimast.Node) bool { return !astSelectorIsUpdate(node) },
  },
  "literal":         {kinds: astSelectorLiteralKinds},
  "thisexpression":  {kinds: []shimast.Kind{shimast.KindThisKeyword}},
  "super":           {kinds: []shimast.Kind{shimast.KindSuperKeyword}},
  "templateliteral": {kinds: []shimast.Kind{shimast.KindTemplateExpression, shimast.KindNoSubstitutionTemplateLiteral}},
  // ESTree models each quasi as a TemplateElement; TypeScript-Go spells them
  // TemplateHead/Middle/Tail. A no-substitution template is its own single
  // quasi (ESTree wraps it in a one-element TemplateLiteral).
  "templateelement": {kinds: []shimast.Kind{
    shimast.KindTemplateHead,
    shimast.KindTemplateMiddle,
    shimast.KindTemplateTail,
    shimast.KindNoSubstitutionTemplateLiteral,
  }},
  "property": {
    kinds: []shimast.Kind{
      shimast.KindPropertyAssignment,
      shimast.KindShorthandPropertyAssignment,
      shimast.KindBindingElement,
      shimast.KindMethodDeclaration,
      shimast.KindGetAccessor,
      shimast.KindSetAccessor,
    },
    accepts: func(node *shimast.Node) bool {
      switch node.Kind {
      case shimast.KindBindingElement:
        element := node.AsBindingElement()
        return element != nil && element.DotDotDotToken == nil &&
          node.Parent != nil && node.Parent.Kind == shimast.KindObjectBindingPattern
      case shimast.KindMethodDeclaration, shimast.KindGetAccessor, shimast.KindSetAccessor:
        return node.Parent != nil && node.Parent.Kind == shimast.KindObjectLiteralExpression
      }
      return true
    },
  },
  "spreadelement": {
    kinds:   []shimast.Kind{shimast.KindSpreadElement, shimast.KindSpreadAssignment},
    accepts: astSelectorIsRead,
  },
  "restelement": {
    kinds: []shimast.Kind{
      shimast.KindSpreadElement,
      shimast.KindSpreadAssignment,
      shimast.KindBindingElement,
      shimast.KindParameter,
    },
    accepts: func(node *shimast.Node) bool {
      switch node.Kind {
      case shimast.KindBindingElement:
        element := node.AsBindingElement()
        return element != nil && element.DotDotDotToken != nil
      case shimast.KindParameter:
        parameter := node.AsParameterDeclaration()
        return parameter != nil && parameter.DotDotDotToken != nil
      }
      return isDestructuringAssignmentTarget(node)
    },
  },
  "tsasexpression":        {kinds: []shimast.Kind{shimast.KindAsExpression}},
  "tstypeassertion":       {kinds: []shimast.Kind{shimast.KindTypeAssertionExpression}},
  "tssatisfiesexpression": {kinds: []shimast.Kind{shimast.KindSatisfiesExpression}},
  "tsnonnullexpression":   {kinds: []shimast.Kind{shimast.KindNonNullExpression}},
}

var astSelectorLiteralKinds = []shimast.Kind{
  shimast.KindNumericLiteral,
  shimast.KindBigIntLiteral,
  shimast.KindStringLiteral,
  shimast.KindRegularExpressionLiteral,
  shimast.KindTrueKeyword,
  shimast.KindFalseKeyword,
  shimast.KindNullKeyword,
}

func astSelectorIsLiteral(node *shimast.Node) bool {
  return node != nil && slices.Contains(astSelectorLiteralKinds, node.Kind)
}

func astSelectorIsRead(node *shimast.Node) bool {
  return !isDestructuringAssignmentTarget(node)
}

func astSelectorIsUpdate(node *shimast.Node) bool {
  operator := shimast.KindUnknown
  switch node.Kind {
  case shimast.KindPrefixUnaryExpression:
    operator = node.AsPrefixUnaryExpression().Operator
  case shimast.KindPostfixUnaryExpression:
    operator = node.AsPostfixUnaryExpression().Operator
  }
  return operator == shimast.KindPlusPlusToken || operator == shimast.KindMinusMinusToken
}
