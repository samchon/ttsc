package linthost

import (
  "encoding/json"
  "errors"
  "path/filepath"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

type reactPerfMatcher func(*Context, *shimast.Node) bool

type reactPerfRule struct {
  optionsRule
  name    string
  message string
  matcher reactPerfMatcher
}

func (reactPerfRule) ValidateOptions(raw json.RawMessage) error {
  return reactPerfNativeAllowListCache.validate(raw)
}

func (r reactPerfRule) Name() string { return r.name }
func (r reactPerfRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxAttribute}
}
func (r reactPerfRule) Check(ctx *Context, node *shimast.Node) {
  if !reactPerfIsTSXFile(ctx) {
    return
  }
  attr := node.AsJsxAttribute()
  if attr == nil || attr.Initializer == nil {
    return
  }
  attrName := shimast.NodeText(attr.Name())
  if reactPerfNativeAllowed(ctx, node, attrName) {
    return
  }
  expr := reactPerfAttributeExpression(attr.Initializer)
  if expr == nil {
    return
  }
  reactPerfEachValue(expr, func(value *shimast.Node) {
    if r.matcher(ctx, value) {
      ctx.Report(value, r.message)
    }
  })
}

type reactPerfRuleOptions struct {
  NativeAllowList json.RawMessage `json:"nativeAllowList"`
}

type reactPerfNativeAllowList struct {
  all bool
  // names holds the prop names in lower case.
  names map[string]struct{}
}

func reactPerfIsTSXFile(ctx *Context) bool {
  if ctx == nil || ctx.File == nil {
    return false
  }
  return strings.EqualFold(filepath.Ext(string(ctx.File.FileName())), ".tsx")
}

func reactPerfAttributeExpression(initializer *shimast.Node) *shimast.Node {
  if initializer == nil {
    return nil
  }
  if initializer.Kind == shimast.KindJsxExpression {
    expr := initializer.AsJsxExpression()
    if expr == nil {
      return nil
    }
    return expr.Expression
  }
  return initializer
}

func reactPerfNativeAllowed(ctx *Context, attrNode *shimast.Node, attrName string) bool {
  if !reactPerfIsIntrinsicAttribute(attrNode) {
    return false
  }
  allow := reactPerfLoadNativeAllowList(ctx)
  if allow.all {
    return true
  }
  if attrName == "" || len(allow.names) == 0 {
    return false
  }
  _, ok := allow.names[strings.ToLower(attrName)]
  return ok
}

var reactPerfNativeAllowListCache = newRuleOptionsCache(parseReactPerfNativeAllowList)

func reactPerfLoadNativeAllowList(ctx *Context) reactPerfNativeAllowList {
  allow, _ := reactPerfNativeAllowListCache.getForContext(ctx)
  return allow
}

func parseReactPerfNativeAllowList(rawPayload json.RawMessage) (reactPerfNativeAllowList, error) {
  if len(rawPayload) == 0 {
    return reactPerfNativeAllowList{}, nil
  }
  var raw reactPerfRuleOptions
  if err := json.Unmarshal(rawPayload, &raw); err != nil {
    return reactPerfNativeAllowList{}, err
  }
  if len(raw.NativeAllowList) == 0 {
    return reactPerfNativeAllowList{}, nil
  }

  var mode string
  if err := json.Unmarshal(raw.NativeAllowList, &mode); err == nil {
    if mode == "all" {
      return reactPerfNativeAllowList{all: true}, nil
    }
    return reactPerfNativeAllowList{}, validateOptionChoice("nativeAllowList", mode, "all")
  }

  var names []string
  if json.Unmarshal(raw.NativeAllowList, &names) != nil {
    return reactPerfNativeAllowList{}, errors.New(`option "nativeAllowList" must be "all" or an array of strings`)
  }
  out := reactPerfNativeAllowList{names: make(map[string]struct{}, len(names))}
  for _, name := range names {
    if name != "" {
      out.names[strings.ToLower(name)] = struct{}{}
    }
  }
  return out, nil
}

func reactPerfIsIntrinsicAttribute(attrNode *shimast.Node) bool {
  if attrNode == nil {
    return false
  }
  parent := attrNode.Parent
  if parent == nil || parent.Kind != shimast.KindJsxAttributes {
    return false
  }
  owner := parent.Parent
  if owner == nil {
    return false
  }

  var tag *shimast.Node
  switch owner.Kind {
  case shimast.KindJsxOpeningElement:
    opening := owner.AsJsxOpeningElement()
    if opening != nil {
      tag = opening.TagName
    }
  case shimast.KindJsxSelfClosingElement:
    selfClosing := owner.AsJsxSelfClosingElement()
    if selfClosing != nil {
      tag = selfClosing.TagName
    }
  }
  if tag == nil || tag.Kind != shimast.KindIdentifier {
    return false
  }
  return shimscanner.IsIntrinsicJsxName(identifierText(tag))
}

// reactPerfEachValue calls visit with every expression whose value node may
// pass on. The left operand of `&&` is left out: it is passed on only when it
// is falsy, which no fresh object is.
func reactPerfEachValue(node *shimast.Node, visit func(*shimast.Node)) {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return
  }
  switch node.Kind {
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    switch binary.OperatorToken.Kind {
    case shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
      reactPerfEachValue(binary.Left, visit)
      reactPerfEachValue(binary.Right, visit)
    case shimast.KindAmpersandAmpersandToken:
      reactPerfEachValue(binary.Right, visit)
    }
  case shimast.KindConditionalExpression:
    cond := node.AsConditionalExpression()
    reactPerfEachValue(cond.WhenTrue, visit)
    reactPerfEachValue(cond.WhenFalse, visit)
  default:
    visit(node)
  }
}

// reactPerfConstructs reports whether node calls the global constructor name,
// with or without `new`.
func reactPerfConstructs(ctx *Context, node *shimast.Node, name string) bool {
  if node.Kind != shimast.KindNewExpression && node.Kind != shimast.KindCallExpression {
    return false
  }
  callee := unwrapReferenceExpression(node.Expression())
  return identifierText(callee) == name && namesGlobal(ctx, callee)
}

func reactPerfIsNewObjectValue(ctx *Context, node *shimast.Node) bool {
  return node.Kind == shimast.KindObjectLiteralExpression || reactPerfConstructs(ctx, node, "Object")
}

func reactPerfIsNewArrayValue(ctx *Context, node *shimast.Node) bool {
  return node.Kind == shimast.KindArrayLiteralExpression || reactPerfConstructs(ctx, node, "Array")
}

func reactPerfIsNewFunctionValue(ctx *Context, node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindFunctionExpression, shimast.KindArrowFunction:
    return true
  case shimast.KindCallExpression:
    // `handler.bind(this)` returns a new function on every call.
    if callee := unwrapReferenceExpression(node.Expression()); callee != nil {
      member, ok := referenceMemberParts(callee)
      if ok && !member.private && member.staticKey != nil && *member.staticKey == "bind" {
        return true
      }
    }
  }
  return reactPerfConstructs(ctx, node, "Function")
}

func reactPerfIsNewJSXValue(_ *Context, node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindJsxElement, shimast.KindJsxSelfClosingElement, shimast.KindJsxFragment:
    return true
  }
  return false
}

func init() {
  Register(reactPerfRule{
    name:    "react-perf/jsx-no-new-object-as-prop",
    message: "Do not pass a freshly-created object as a JSX prop.",
    matcher: reactPerfIsNewObjectValue,
  })
  Register(reactPerfRule{
    name:    "react-perf/jsx-no-new-array-as-prop",
    message: "Do not pass a freshly-created array as a JSX prop.",
    matcher: reactPerfIsNewArrayValue,
  })
  Register(reactPerfRule{
    name:    "react-perf/jsx-no-new-function-as-prop",
    message: "Do not pass a freshly-created function as a JSX prop.",
    matcher: reactPerfIsNewFunctionValue,
  })
  Register(reactPerfRule{
    name:    "react-perf/jsx-no-jsx-as-prop",
    message: "Do not pass freshly-created JSX as a JSX prop.",
    matcher: reactPerfIsNewJSXValue,
  })
}
