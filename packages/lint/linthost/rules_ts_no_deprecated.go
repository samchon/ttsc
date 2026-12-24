// typescript/no-deprecated: flag references to declarations annotated
// `@deprecated` in their JSDoc. The deprecation marker is the API
// owner's signal that a binding is on its way out; callers that keep
// reaching for it accumulate work to undo later, and the rule surfaces
// the dependency at the reference site. typescript-eslint:
// https://typescript-eslint.io/rules/no-deprecated/
//
// Type-aware. The rule visits each identifier and private name, which most
// references end with: the tail of a property access, a callee, a JSX tag name.
// It asks the Checker for the symbol at the reference location, through its
// imports. When a declaration carries a `@deprecated` JSDoc tag (attached either
// to itself or to its statement — JSDoc on a VariableStatement covers
// the inner VariableDeclaration), the rule reports at the reference with
// the reason when the tag gives one. A call is judged by the overload it
// resolves to, and a function that is only named by all of its overloads.
//
// Three references are written without such a name. `object["key"]` names a
// property by a literal key, `super()` a constructor by the keyword, and the
// keys of an object literal and of JSX attributes name the properties of the
// type that takes them. That type is asked for once per literal or element. A
// key in brackets that is no literal passes, unlike upstream, because nearly
// every one of them is an index.
//
// The keys of an assignment pattern read the value it takes apart. Upstream looks
// them up in the pattern itself, where no tag stands, and so reports
// `const { old } = box` but not `({ old } = box)`. This rule reports both.
//
// Identifiers at a declaration-name position (`function foo`, `const foo`,
// `class Foo`, …) are skipped — they are the marker, not a reference.
package linthost

import (
  "slices"
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noDeprecated struct{}

func (noDeprecated) Name() string { return "typescript/no-deprecated" }
func (noDeprecated) NeedsTypeChecker() bool {
  return true
}
func (noDeprecated) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindIdentifier,
    shimast.KindPrivateIdentifier,
    shimast.KindElementAccessExpression,
    shimast.KindSuperKeyword,
    shimast.KindObjectLiteralExpression,
    shimast.KindJsxAttributes,
  }
}
func (noDeprecated) Check(ctx *Context, node *shimast.Node) {
  switch node.Kind {
  case shimast.KindElementAccessExpression:
    member, ok := referenceMemberParts(node)
    if !ok || member.staticKey == nil {
      return
    }
    holder := ctx.Checker.GetNonNullableType(ctx.Checker.GetTypeAtLocation(member.object))
    if symbol := ctx.Checker.GetPropertyOfType(holder, *member.staticKey); symbol != nil {
      key := node.AsElementAccessExpression().ArgumentExpression
      noDeprecatedReport(ctx, key, *member.staticKey, noDeprecatedTagBehind(ctx, key, symbol))
    }
  case shimast.KindSuperKeyword:
    // The `extends` clause reports a deprecated class. Only the call tells which
    // constructor it uses.
    if parent := node.Parent; parent.Kind == shimast.KindCallExpression && parent.Expression() == node {
      if signature := ctx.Checker.GetResolvedSignature(parent); signature != nil && signature.Declaration() != nil {
        noDeprecatedReport(ctx, node, "super", deprecatedJSDocTagOf(signature.Declaration()))
      }
    }
  case shimast.KindObjectLiteralExpression, shimast.KindJsxAttributes:
    noDeprecatedCheckKeys(ctx, node)
  default:
    if noDeprecatedSkipIdentifier(node) {
      return
    }
    symbol := noDeprecatedSymbolOf(ctx, node)
    // Don't report when this identifier IS the name of one of the
    // symbol's declarations — that's the deprecation marker itself.
    if symbol == nil || noDeprecatedLocationIsDeclarationName(node, symbol) {
      return
    }
    noDeprecatedReport(ctx, node, shimast.NodeText(node), noDeprecatedTagBehind(ctx, node, symbol))
  }
}

// noDeprecatedReport reports the use of name at node when tag marks what it
// stands for.
func noDeprecatedReport(ctx *Context, node *shimast.Node, name string, tag *shimast.Node) {
  if tag == nil {
    return
  }
  message := "`" + name + "` is deprecated."
  if comment := jsdocDeprecatedComment(tag); comment != "" {
    message = message + " " + comment
  }
  ctx.Report(node, message)
}

// noDeprecatedTagBehind returns the tag of what node stands for with symbol, or
// nil. An imported name stands for a chain of aliases, any of which may carry the
// tag: the re-export or the declaration at its end. Broken code can close the
// chain to a ring.
func noDeprecatedTagBehind(ctx *Context, node *shimast.Node, symbol *shimast.Symbol) *shimast.Node {
  passed := map[*shimast.Symbol]bool{}
  for shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsAlias != 0 {
    if tag := deprecatedTagOfSymbol(ctx, symbol); tag != nil {
      return tag
    }
    if passed[symbol] || len(shimast.SymbolDeclarationsOf(symbol)) == 0 {
      break
    }
    passed[symbol] = true
    target := ctx.Checker.GetImmediateAliasedSymbol(symbol)
    if target == nil {
      break
    }
    symbol = target
  }
  return noDeprecatedTagOfUse(ctx, node, symbol)
}

// noDeprecatedCheckKeys reports the keys of an object literal or of the
// attributes of a JSX element that name a deprecated property of the type that
// takes them.
func noDeprecatedCheckKeys(ctx *Context, node *shimast.Node) {
  var taker *shimchecker.Type
  for _, property := range node.Properties() {
    key, known := staticPropertyName(property.Name())
    if !known {
      continue
    }
    if taker == nil {
      if node.Kind == shimast.KindObjectLiteralExpression && isDestructuringAssignmentTarget(node) {
        noDeprecatedCheckPattern(ctx, node)
        return
      }
      if taker = ctx.Checker.GetContextualType(node, 0); taker == nil {
        return
      }
      if constraint := ctx.Checker.GetBaseConstraintOfType(taker); constraint != nil {
        taker = constraint
      }
    }
    noDeprecatedReport(ctx, property.Name(), key, noDeprecatedTagOfKey(ctx, taker, key))
  }
}

// noDeprecatedCheckPattern reports the keys of an assignment pattern that read a
// deprecated property, as the names in `const { old: a } = object` do.
func noDeprecatedCheckPattern(ctx *Context, pattern *shimast.Node) {
  source := typeTakenApart(ctx, pattern)
  if source == nil {
    return
  }
  for _, property := range pattern.Properties() {
    key, known := staticPropertyName(property.Name())
    if !known {
      continue
    }
    if symbol := ctx.Checker.GetPropertyOfType(source, key); symbol != nil {
      noDeprecatedReport(ctx, property.Name(), key, deprecatedTagOfSymbol(ctx, symbol))
    }
  }
}

// typeTakenApart returns the type of the value that an assignment pattern takes
// apart, or nil when no assignment names that value, as in the head of a
// `for...of`. A nested pattern takes the property or the element at its place,
// whatever default stands beside it.
func typeTakenApart(ctx *Context, pattern *shimast.Node) *shimchecker.Type {
  child, parent := outsideWrappers(pattern)
  if parent.Kind == shimast.KindBinaryExpression {
    if !isDestructuringAssignmentTarget(parent) {
      return ctx.Checker.GetNonNullableType(ctx.Checker.GetTypeAtLocation(parent.AsBinaryExpression().Right))
    }
    child, parent = outsideWrappers(parent)
  }
  var taken *shimchecker.Type
  switch parent.Kind {
  case shimast.KindPropertyAssignment:
    if key, known := staticPropertyName(parent.Name()); known {
      if holder := typeTakenApart(ctx, parent.Parent); holder != nil {
        taken = shimchecker.Checker_getTypeOfPropertyOfType(ctx.Checker, holder, key)
      }
    }
  case shimast.KindArrayLiteralExpression:
    holder := typeTakenApart(ctx, parent)
    if holder == nil {
      return nil
    }
    // Only a tuple has a property for the place.
    place := strconv.Itoa(slices.Index(parent.Elements(), child))
    if taken = shimchecker.Checker_getTypeOfPropertyOfType(ctx.Checker, holder, place); taken == nil {
      taken = shimchecker.Checker_getSynchronousIterationYieldType(ctx.Checker, holder)
    }
  }
  if taken == nil {
    return nil
  }
  return ctx.Checker.GetNonNullableType(taken)
}

// noDeprecatedTagOfKey returns the tag of the property that key names in taker,
// or in one part of it. The first part with a tag answers, as upstream.
func noDeprecatedTagOfKey(ctx *Context, taker *shimchecker.Type, key string) *shimast.Node {
  if taker.Flags()&(shimchecker.TypeFlagsUnion|shimchecker.TypeFlagsIntersection) != 0 {
    for _, part := range taker.Types() {
      if tag := noDeprecatedTagOfKey(ctx, part, key); tag != nil {
        return tag
      }
    }
    return nil
  }
  if taker.Flags()&shimchecker.TypeFlagsObject == 0 {
    return nil
  }
  symbol := ctx.Checker.GetPropertyOfType(taker, key)
  if symbol == nil {
    return nil
  }
  return deprecatedTagOfSymbol(ctx, symbol)
}

// noDeprecatedSymbolOf returns the symbol whose tag decides node. Two names both
// declare something and use something else: `{ value }` reads a variable, and
// `const { value } = object` reads a property.
func noDeprecatedSymbolOf(ctx *Context, node *shimast.Node) *shimast.Symbol {
  switch parent := node.Parent; parent.Kind {
  case shimast.KindShorthandPropertyAssignment:
    return ctx.Checker.GetShorthandAssignmentValueSymbol(parent)
  case shimast.KindBindingElement:
    element := parent.AsBindingElement()
    names := element.PropertyName == node || element.PropertyName == nil && element.Name() == node
    if names && element.DotDotDotToken == nil && parent.Parent.Kind == shimast.KindObjectBindingPattern {
      return ctx.Checker.GetPropertyOfType(ctx.Checker.GetTypeAtLocation(parent.Parent), identifierText(node))
    }
  }
  return ctx.Checker.GetSymbolAtLocation(node)
}

// noDeprecatedTagOfUse returns the tag of the declaration that node uses. A call
// uses the overload it resolves to, so a tag on another one says nothing. The
// tag of a JSX element calls its component.
func noDeprecatedTagOfUse(ctx *Context, node *shimast.Node, symbol *shimast.Symbol) *shimast.Node {
  child := node
  switch parent := node.Parent; parent.Kind {
  case shimast.KindPropertyAccessExpression:
    if parent.Name() == node {
      child = parent
    }
  case shimast.KindElementAccessExpression:
    if parent.AsElementAccessExpression().ArgumentExpression == node {
      child = parent
    }
  }
  child, parent := outsideWrappers(child)
  called := false
  switch parent.Kind {
  case shimast.KindCallExpression, shimast.KindNewExpression:
    called = parent.Expression() == child
  case shimast.KindTaggedTemplateExpression:
    called = parent.AsTaggedTemplateExpression().Tag == child
  case shimast.KindJsxOpeningElement, shimast.KindJsxSelfClosingElement:
    called = parent.TagName() == child
  }
  if called {
    if signature := ctx.Checker.GetResolvedSignature(parent); signature != nil && signature.Declaration() != nil {
      declaration := signature.Declaration()
      if tag := deprecatedJSDocTagOf(declaration); tag != nil {
        return tag
      }
      if slices.Contains(shimast.SymbolDeclarationsOf(symbol), declaration) {
        return nil
      }
    }
  }
  return deprecatedTagOfSymbol(ctx, symbol)
}

// noDeprecatedSkipIdentifier reports whether an identifier visit
// should be skipped. The skipped positions are:
//
//   - the LHS of a QualifiedName (`A.B` — only `B` resolves to the
//     referenced symbol);
//   - the key of an object literal or a JSX attribute, which
//     noDeprecatedCheckKeys reads with its whole literal or element;
//   - the names of an import or export specifier, which only pass the
//     declaration on. Each use of the imported name is reported;
//   - a closing JSX tag, which repeats the opening one.
//
// The general "is this identifier the declaration name?" gate is
// applied later against the resolved symbol's declarations — see
// `noDeprecatedLocationIsDeclarationName` — which handles every
// declaration kind without enumerating each one here.
func noDeprecatedSkipIdentifier(node *shimast.Node) bool {
  parent := node.Parent
  switch parent.Kind {
  case shimast.KindQualifiedName:
    return parent.AsQualifiedName().Left == node
  case shimast.KindPropertyAssignment:
    return parent.Name() == node
  case shimast.KindJsxAttribute:
    return true
  case shimast.KindImportSpecifier, shimast.KindExportSpecifier, shimast.KindImportClause,
    shimast.KindNamespaceImport, shimast.KindNamespaceExport:
    return true
  }
  for parent.Kind == shimast.KindPropertyAccessExpression {
    parent = parent.Parent
  }
  return parent.Kind == shimast.KindJsxClosingElement
}

// noDeprecatedLocationIsDeclarationName reports whether `loc` is the
// name node of one of `symbol`'s declarations — i.e. the deprecation
// marker itself rather than a reference site.
func noDeprecatedLocationIsDeclarationName(loc *shimast.Node, symbol *shimast.Symbol) bool {
  return slices.ContainsFunc(shimast.SymbolDeclarationsOf(symbol), func(declaration *shimast.Node) bool {
    return declaration.Name() == loc
  })
}

type deprecatedTagsKey struct{}

// deprecatedTagOfSymbol returns the first `@deprecated` tag on the declarations
// of symbol, or nil. The search runs once for all uses in the file.
func deprecatedTagOfSymbol(ctx *Context, symbol *shimast.Symbol) *shimast.Node {
  var tags map[*shimast.Symbol]*shimast.Node
  if cached, ok := ctx.fileValue(deprecatedTagsKey{}); ok {
    tags = cached.(map[*shimast.Symbol]*shimast.Node)
  } else {
    tags = map[*shimast.Symbol]*shimast.Node{}
    ctx.setFileValue(deprecatedTagsKey{}, tags)
  }
  tag, known := tags[symbol]
  if !known {
    tag = findDeprecatedJSDocTag(symbol)
    tags[symbol] = tag
  }
  return tag
}

// findDeprecatedJSDocTag walks the symbol's declarations for a
// `@deprecated` JSDoc tag and returns the first one found. A function or method
// is deprecated only with all of its overloads, as in the compiler: a use that
// is no call picks none of them.
func findDeprecatedJSDocTag(symbol *shimast.Symbol) *shimast.Node {
  overloaded := shimast.SymbolFlagsOf(symbol)&(shimast.SymbolFlagsFunction|shimast.SymbolFlagsMethod) != 0
  var found *shimast.Node
  for _, decl := range shimast.SymbolDeclarationsOf(symbol) {
    tag := deprecatedJSDocTagOf(decl)
    if tag == nil && overloaded && shimast.IsFunctionLike(decl) {
      return nil
    }
    if found == nil {
      found = tag
    }
  }
  return found
}

// deprecatedJSDocTagOf returns the `@deprecated` tag of a declaration. The
// comment above `const a = 1, { b } = c` belongs to the statement and the one
// above `export { d }` to the export declaration, so the walk climbs to them.
// It stops there: a member of a deprecated class is not deprecated itself, and
// neither is what a deprecated function declares inside.
func deprecatedJSDocTagOf(node *shimast.Node) *shimast.Node {
  for n := node; n != nil; n = n.Parent {
    for _, jsdoc := range n.JSDoc(nil) {
      tags := jsdoc.AsJSDoc().Tags
      if tags == nil {
        continue
      }
      for _, tag := range tags.Nodes {
        if tag.Kind == shimast.KindJSDocDeprecatedTag {
          return tag
        }
      }
    }
    switch n.Kind {
    case shimast.KindVariableDeclaration, shimast.KindVariableDeclarationList, shimast.KindBindingElement,
      shimast.KindObjectBindingPattern, shimast.KindArrayBindingPattern,
      shimast.KindExportSpecifier, shimast.KindNamedExports:
    default:
      return nil
    }
  }
  return nil
}

// jsdocDeprecatedComment returns the reason written behind `@deprecated`, on one
// line. Empty when the tag has none.
func jsdocDeprecatedComment(tag *shimast.Node) string {
  file := shimast.GetSourceFileOfNode(tag)
  // The parser drops the white space behind the name of a link and the line
  // break behind the link, so the source tells whether the next word is apart.
  // `{@link https://a.b}` has the name `https`.
  separator := func(end int) string {
    if end < len(file.Text()) && strings.IndexByte(" \t\r\n", file.Text()[end]) >= 0 {
      return " "
    }
    return ""
  }
  var reason strings.Builder
  for _, part := range tag.Comments() {
    if part.Kind == shimast.KindJSDocText {
      reason.WriteString(shimast.NodeText(part))
      continue
    }
    if name := part.Name(); name != nil {
      reason.WriteString(shimast.NodeText(name) + separator(name.End()))
    }
    reason.WriteString(shimast.NodeText(part) + separator(part.End()))
  }
  return strings.Join(strings.Fields(reason.String()), " ")
}

func init() {
  Register(noDeprecated{})
}
