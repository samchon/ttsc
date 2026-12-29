// typescript/no-restricted-types implements typescript-eslint's configurable
// spelling policy for type syntax. The rule has no implicit restrictions: a
// type is rejected only when its whitespace-normalized source spelling is an
// enabled key in the configured `types` map.
//
// https://typescript-eslint.io/rules/no-restricted-types/
package linthost

import (
  "encoding/json"
  "errors"
  "fmt"
  "strings"
  "unicode"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noRestrictedTypes struct{ optionsRule }

type noRestrictedTypeConfig struct {
  enabled     bool
  message     string
  fixWith     string
  suggestions []string
}

func (noRestrictedTypes) Name() string { return "typescript/no-restricted-types" }
func (noRestrictedTypes) Visits() []shimast.Kind {
  // Decode the options once per file, then inspect only the upstream rule's
  // supported type-syntax surfaces during one AST walk.
  return []shimast.Kind{shimast.KindSourceFile}
}

var noRestrictedTypesOptionsCache = newRuleOptionsCache(decodeNoRestrictedTypesOptions)

func (noRestrictedTypes) ValidateOptions(raw json.RawMessage) error {
  _, err := noRestrictedTypesOptionsCache.get(raw)
  return err
}

func (noRestrictedTypes) Check(ctx *Context, node *shimast.Node) {
  configured, err := noRestrictedTypesOptionsCache.getForContext(ctx)
  if err != nil || len(configured) == 0 {
    // Real config-loading paths reject malformed settings through
    // ValidateOptions. A directly constructed resolver still fails safely.
    return
  }
  forEachFileNodeOf(ctx, noRestrictedTypeKinds, func(candidate *shimast.Node) {
    checkNoRestrictedTypeNode(ctx, candidate, configured)
  })
}

// noRestrictedTypeKinds are the kinds checkNoRestrictedTypeNode judges.
var noRestrictedTypeKinds = []shimast.Kind{
  shimast.KindTypeReference,
  shimast.KindExpressionWithTypeArguments,
  shimast.KindTupleType,
  shimast.KindTypeLiteral,
  shimast.KindNullKeyword,
  shimast.KindVoidKeyword,
  shimast.KindBigIntKeyword,
  shimast.KindBooleanKeyword,
  shimast.KindNeverKeyword,
  shimast.KindNumberKeyword,
  shimast.KindObjectKeyword,
  shimast.KindStringKeyword,
  shimast.KindSymbolKeyword,
  shimast.KindUndefinedKeyword,
  shimast.KindUnknownKeyword,
}

func checkNoRestrictedTypeNode(
  ctx *Context,
  node *shimast.Node,
  configured map[string]noRestrictedTypeConfig,
) {
  switch node.Kind {
  case shimast.KindTypeReference:
    ref := node.AsTypeReferenceNode()
    reportRestrictedType(ctx, ref.TypeName, configured)
    if ref.TypeArguments != nil {
      reportRestrictedType(ctx, node, configured)
    }
  case shimast.KindExpressionWithTypeArguments:
    // The base of a class is a value, which upstream does not check either.
    if !isTypeOnlyHeritage(node) {
      return
    }
    heritage := node.AsExpressionWithTypeArguments()
    reportRestrictedType(ctx, heritage.Expression, configured)
    if heritage.TypeArguments != nil {
      reportRestrictedType(ctx, node, configured)
    }
  case shimast.KindTupleType:
    if len(node.AsTupleTypeNode().Elements.Nodes) == 0 {
      reportRestrictedType(ctx, node, configured)
    }
  case shimast.KindTypeLiteral:
    if len(containerMembers(node)) == 0 {
      reportRestrictedType(ctx, node, configured)
    }
  case shimast.KindNullKeyword:
    // TypeScript-Go shares NullKeyword between the runtime literal and the
    // token wrapped by a null LiteralType. typescript-estree exposes only the
    // latter as TSNullKeyword to this rule.
    if node.Parent.Kind == shimast.KindLiteralType {
      reportRestrictedType(ctx, node, configured)
    }
  case shimast.KindVoidKeyword:
    // Exclude the runtime `void expression` operator; only the type keyword is
    // a typescript-eslint TSVoidKeyword listener target.
    if node.Parent.Kind != shimast.KindVoidExpression {
      reportRestrictedType(ctx, node, configured)
    }
  case shimast.KindBigIntKeyword,
    shimast.KindBooleanKeyword,
    shimast.KindNeverKeyword,
    shimast.KindNumberKeyword,
    shimast.KindObjectKeyword,
    shimast.KindStringKeyword,
    shimast.KindSymbolKeyword,
    shimast.KindUndefinedKeyword,
    shimast.KindUnknownKeyword:
    reportRestrictedType(ctx, node, configured)
  }
}

func reportRestrictedType(
  ctx *Context,
  node *shimast.Node,
  configured map[string]noRestrictedTypeConfig,
) {
  name := normalizeRestrictedTypeName(nodeText(ctx.File, node))
  restriction, ok := configured[name]
  if !ok || !restriction.enabled || name == "" {
    return
  }

  message := fmt.Sprintf("Don't use `%s` as a type.", name)
  if restriction.message != "" {
    message += " " + restriction.message
  }
  pos, end := tokenRange(ctx.File, node)
  if pos < 0 {
    ctx.Report(node, message)
    return
  }

  src := ctx.File.Text()
  var fix []TextEdit
  if restriction.fixWith != "" {
    fix = []TextEdit{{Pos: pos, End: end, Text: spliceText(src, pos, end, restriction.fixWith)}}
  }
  suggestions := make([]Suggestion, 0, len(restriction.suggestions))
  for _, replacement := range restriction.suggestions {
    suggestions = append(suggestions, Suggestion{
      Title: fmt.Sprintf("Replace `%s` with `%s`.", name, replacement),
      Edits: []TextEdit{{Pos: pos, End: end, Text: spliceText(src, pos, end, replacement)}},
    })
  }
  ctx.ReportFixSuggestions(node, message, fix, suggestions...)
}

// decodeNoRestrictedTypesOptions reads the names of types in their written order.
// Names that differ in whitespace only are one name, and the later entry wins, as
// in the Map of upstream.
func decodeNoRestrictedTypesOptions(raw json.RawMessage) (map[string]noRestrictedTypeConfig, error) {
  var types []ruleOptionMember
  if err := readRuleObject(raw, map[string]func(json.RawMessage) error{
    "types": memberListOption(&types),
  }); err != nil {
    refused := err.(*ruleOptionError)
    switch {
    case !json.Valid(raw):
      return nil, fmt.Errorf("decode options.types: %w", refused.cause)
    case refused.name == "types":
      return nil, errors.New("options.types must be an object")
    }
    return nil, err
  }
  configured := make(map[string]noRestrictedTypeConfig, len(types))
  for _, entry := range types {
    restriction, err := decodeRestrictedTypeConfig(entry.value)
    if err != nil {
      return nil, fmt.Errorf("options.types[%q]: %w", entry.name, err)
    }
    configured[normalizeRestrictedTypeName(entry.name)] = restriction
  }
  return configured, nil
}

func decodeRestrictedTypeConfig(raw json.RawMessage) (noRestrictedTypeConfig, error) {
  if string(raw) == "null" {
    return noRestrictedTypeConfig{}, nil
  }
  restriction := noRestrictedTypeConfig{enabled: true}
  if booleanOption(&restriction.enabled)(raw) == nil || textOption(&restriction.message)(raw) == nil {
    return restriction, nil
  }
  if raw[0] != '{' {
    return noRestrictedTypeConfig{}, errors.New("restriction must be a boolean, string, object, or null")
  }
  // The official runtime schema keeps message optional even though its
  // exported TypeScript object type requires one. Empty, fix-only, and
  // suggest-only objects therefore ban with the standard diagnostic.
  if err := readRuleObjectInAnyCase(raw, map[string]func(json.RawMessage) error{
    "message": textOption(&restriction.message),
    "fixWith": textOption(&restriction.fixWith),
    "suggest": textListOption(&restriction.suggestions),
  }); err != nil {
    refused := err.(*ruleOptionError)
    switch {
    case refused.unknown:
      err = fmt.Errorf("invalid restriction object: json: unknown field %q", refused.name)
    case refused.name == "suggest":
      err = errors.New("restriction object suggest must be a string array")
    default:
      err = fmt.Errorf("restriction object %s must be a string", refused.name)
    }
    return noRestrictedTypeConfig{}, err
  }
  return restriction, nil
}

func normalizeRestrictedTypeName(name string) string {
  return strings.Map(func(r rune) rune {
    if unicode.IsSpace(r) || r == '\ufeff' {
      return -1
    }
    return r
  }, name)
}

func init() {
  Register(noRestrictedTypes{})
}
