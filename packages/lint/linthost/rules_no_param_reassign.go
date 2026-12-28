// noParamReassign rejects writes to the binding introduced by a function
// parameter. Binding identity comes from the TypeScript checker, so a local
// shadow is independent while a nested function that closes over the parameter
// still counts. Destructured, defaulted, and rest parameters are resolved by
// their individual binding leaves.
//
// With `props: true`, the rule also follows the parameter reference through
// member, call, conditional-result, and destructuring-target syntax to find
// property writes. The two official ignore lists apply only to those property
// writes; assigning the parameter binding itself is always reported.
// https://eslint.org/docs/latest/rules/no-param-reassign
package linthost

import (
  "encoding/json"
  "errors"
  "fmt"
  "regexp"
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noParamReassign struct{ optionsRule }

type noParamReassignOptions struct {
  props           bool
  ignoredNames    map[string]struct{}
  ignoredPatterns []*regexp.Regexp
}

type noParamReassignParameter struct {
  name string
}

func (noParamReassign) Name() string { return "no-param-reassign" }
func (noParamReassign) NeedsTypeChecker() bool {
  return true
}
func (noParamReassign) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }

func (noParamReassign) ValidateOptions(raw json.RawMessage) error {
  _, err := noParamReassignOptionsCache.get(raw)
  return err
}

var noParamReassignOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (noParamReassignOptions, error) {
  var props *bool
  var names []string
  var patterns []*regexp.Regexp
  if err := readRuleObject(raw, map[string]func(json.RawMessage) error{
    "props":                               ruleOptionValue(&props, "a boolean"),
    "ignorePropertyModificationsFor":      uniqueTextListOption(&names),
    "ignorePropertyModificationsForRegex": uniquePatternListOption(&patterns),
  }); err != nil {
    if !json.Valid(raw) {
      err = fmt.Errorf("options must be valid JSON: %w", errors.Unwrap(err))
    }
    return noParamReassignOptions{}, err
  }
  if props != nil && !*props && (names != nil || patterns != nil) {
    return noParamReassignOptions{}, errors.New(`ignore options cannot be combined with "props" set to false`)
  }
  options := noParamReassignOptions{
    props:           props != nil && *props,
    ignoredNames:    make(map[string]struct{}, len(names)),
    ignoredPatterns: patterns,
  }
  for _, name := range names {
    options.ignoredNames[name] = struct{}{}
  }
  return options, nil
})

func (noParamReassign) Check(ctx *Context, node *shimast.Node) {
  options, _ := noParamReassignOptionsCache.getForContext(ctx)

  parameters := make(map[*shimast.Symbol]noParamReassignParameter)
  parameterNames := make(map[string]struct{})
  forEachFileNodeOf(ctx, functionLikeKinds, func(child *shimast.Node) {
    for _, parameterNode := range child.Parameters() {
      for _, nameNode := range bindingIdentifierNodes(parameterNode.Name()) {
        name := identifierText(nameNode)
        symbol := noParamReassignParameterSymbol(ctx, parameterNode, nameNode, name)
        if symbol == nil || name == "" {
          continue
        }
        parameters[symbol] = noParamReassignParameter{name: name}
        parameterNames[name] = struct{}{}
      }
    }
  })
  if len(parameters) == 0 {
    return
  }

  directTargets := make(map[*shimast.Node]struct{})
  // A write has its targets to itself, so none comes here twice.
  reportDirectTarget := func(target *shimast.Node) {
    if _, possible := parameterNames[identifierText(target)]; !possible {
      return
    }
    parameter, ok := parameters[valueSymbolAtIdentifier(ctx, target)]
    if !ok {
      return
    }
    directTargets[target] = struct{}{}
    ctx.Report(target, "Assignment to function parameter '"+parameter.name+"'.")
  }

  forEachFileNodeOf(ctx, writeKinds, func(child *shimast.Node) {
    for _, target := range writeTargetIdentifiers(child) {
      reportDirectTarget(target)
    }
  })

  if !options.props {
    return
  }

  forEachFileNode(ctx, shimast.KindIdentifier, func(child *shimast.Node) {
    if _, direct := directTargets[child]; direct {
      return
    }
    name := identifierText(child)
    if _, possibleParameter := parameterNames[name]; !possibleParameter {
      return
    }
    if options.ignores(name) {
      return
    }
    if !noParamReassignModifiesProperty(child) {
      return
    }
    parameter, ok := parameters[valueSymbolAtIdentifier(ctx, child)]
    if !ok {
      return
    }
    ctx.Report(child, "Assignment to property of function parameter '"+parameter.name+"'.")
  })
}

// A TypeScript parameter property has two symbols at one declaration: the
// constructor-local parameter and the class member. GetSymbolAtLocation is
// deliberately fuzzy for declaration names and may select the member, while
// references in the constructor body resolve to the parameter. The constructor
// locals are the canonical binding table for body references; looking up that
// table also avoids the checker's pair API, which panics on malformed parameter
// properties instead of returning a partial result.
func noParamReassignParameterSymbol(
  ctx *Context,
  parameterNode *shimast.Node,
  nameNode *shimast.Node,
  name string,
) *shimast.Symbol {
  if parameterNode.Parent.Kind == shimast.KindConstructor && isParameterProperty(parameterNode) {
    return parameterNode.Parent.Locals().Get(name)
  }
  return ctx.Checker.GetSymbolAtLocation(nameNode)
}

// ignores reports whether the options let the properties of a parameter with
// this name be written.
func (o noParamReassignOptions) ignores(name string) bool {
  if _, ignored := o.ignoredNames[name]; ignored {
    return true
  }
  return slices.ContainsFunc(o.ignoredPatterns, func(pattern *regexp.Regexp) bool {
    return pattern.MatchString(name)
  })
}

// noParamReassignModifiesProperty mirrors ESLint's reference-parent walk. A
// parameter reference contributes to the value being mutated only through the
// receiver/callee side of member and call expressions. Computed keys, call
// arguments, property names, and conditional tests are read-only branches. So is
// a default: the name of a shorthand property is a direct target, and that of a
// binding element a declaration.
func noParamReassignModifiesProperty(identifier *shimast.Node) bool {
  for current := identifier; ; current = current.Parent {
    parent := current.Parent
    switch parent.Kind {
    case shimast.KindBinaryExpression:
      expression := parent.AsBinaryExpression()
      if isAssignmentOperator(expression.OperatorToken.Kind) {
        return expression.Left == current
      }
    case shimast.KindPrefixUnaryExpression:
      if updateOperand(parent) != nil {
        return true
      }
    case shimast.KindPostfixUnaryExpression, shimast.KindDeleteExpression:
      return true
    case shimast.KindForInStatement, shimast.KindForOfStatement:
      return parent.AsForInOrOfStatement().Initializer == current
    case shimast.KindCallExpression, shimast.KindNewExpression,
      shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
      if parent.Expression() != current {
        return false
      }
    case shimast.KindConditionalExpression:
      if parent.AsConditionalExpression().Condition == current {
        return false
      }
    case shimast.KindPropertyAssignment:
      if parent.Name() == current {
        return false
      }
    case shimast.KindShorthandPropertyAssignment, shimast.KindBindingElement, shimast.KindComputedPropertyName:
      return false
    }
    if noParamReassignPropertyWalkStopsAt(parent) {
      return false
    }
  }
}

func noParamReassignPropertyWalkStopsAt(node *shimast.Node) bool {
  if node.Kind == shimast.KindSourceFile || isFunctionLikeKind(node) {
    return true
  }
  if node.Kind >= shimast.KindFirstStatement && node.Kind <= shimast.KindLastStatement {
    return true
  }
  switch node.Kind {
  case shimast.KindParameter,
    shimast.KindVariableDeclaration,
    shimast.KindPropertyDeclaration,
    shimast.KindClassDeclaration,
    shimast.KindInterfaceDeclaration,
    shimast.KindTypeAliasDeclaration,
    shimast.KindEnumDeclaration,
    shimast.KindModuleDeclaration:
    return true
  }
  return false
}

func init() {
  Register(noParamReassign{})
}
