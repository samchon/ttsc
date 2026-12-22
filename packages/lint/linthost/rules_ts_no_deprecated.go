// typescript/no-deprecated: flag references to declarations annotated
// `@deprecated` in their JSDoc. The deprecation marker is the API
// owner's signal that a binding is on its way out; callers that keep
// reaching for it accumulate work to undo later, and the rule surfaces
// the dependency at the reference site. typescript-eslint:
// https://typescript-eslint.io/rules/no-deprecated/
//
// Type-aware. The rule visits the AST kinds that name a symbol —
// bare identifiers, property-access expressions, call / new
// expressions, and JSX opening / self-closing tag names — and asks the
// Checker for the symbol at the reference location, through its imports.
// When a declaration carries a `@deprecated` JSDoc tag (attached either
// to itself or to its statement — JSDoc on a VariableStatement covers
// the inner VariableDeclaration), the rule reports at the reference with
// the reason when the tag gives one. A call is judged by the overload it
// resolves to.
//
// To avoid double-firing and silencing the deprecation site itself:
//
//   - identifiers at a declaration-name position (`function foo`,
//     `const foo`, `class Foo`, …) are skipped — they are the marker,
//     not a reference;
//   - the bare-identifier arm reports the canonical reference position
//     for property-access tails, JSX tag names, and call / new callees,
//     so the CallExpression, NewExpression, PropertyAccessExpression,
//     and JSX-element arms register only to keep the rule honest about
//     what it inspects — they don't report a second time.
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noDeprecated struct{}

func (noDeprecated) Name() string { return "typescript/no-deprecated" }
func (noDeprecated) NeedsTypeChecker() bool {
  return true
}
func (noDeprecated) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindIdentifier,
    shimast.KindPropertyAccessExpression,
    shimast.KindCallExpression,
    shimast.KindNewExpression,
    shimast.KindJsxOpeningElement,
    shimast.KindJsxSelfClosingElement,
  }
}
func (noDeprecated) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  // All non-identifier kinds delegate to the identifier walk for
  // reporting — they're listed in Visits() to keep the contract
  // explicit about which structural shapes carry symbol references,
  // but the actual diagnostic is emitted once per identifier so a
  // chain like `obj.method()` reports the `method` identifier, not
  // the surrounding PropertyAccess and CallExpression as well.
  if node.Kind != shimast.KindIdentifier {
    return
  }
  if noDeprecatedSkipIdentifier(node) {
    return
  }
  symbol := noDeprecatedSymbolOf(ctx, node)
  // Don't report when this identifier IS the name of one of the
  // symbol's declarations — that's the deprecation marker itself.
  if symbol == nil || noDeprecatedLocationIsDeclarationName(node, symbol) {
    return
  }
  // An imported name stands for a chain of aliases, any of which may carry the
  // tag: the re-export or the declaration at its end. Broken code can close the
  // chain to a ring.
  var tag *shimast.Node
  passed := map[*shimast.Symbol]bool{}
  for shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsAlias != 0 {
    tag = findDeprecatedJSDocTag(symbol)
    if tag != nil || passed[symbol] || len(shimast.SymbolDeclarationsOf(symbol)) == 0 {
      break
    }
    passed[symbol] = true
    target := ctx.Checker.GetImmediateAliasedSymbol(symbol)
    if target == nil {
      break
    }
    symbol = target
  }
  if tag == nil {
    tag = noDeprecatedTagOfUse(ctx, node, symbol)
  }
  if tag == nil {
    return
  }
  name := identifierText(node)
  if name == "" {
    name = shimast.SymbolNameOf(symbol)
  }
  message := "`" + name + "` is deprecated."
  if comment := jsdocDeprecatedComment(tag); comment != "" {
    message = message + " " + comment
  }
  ctx.Report(node, message)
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
      if source := ctx.Checker.GetTypeAtLocation(parent.Parent); source != nil {
        return ctx.Checker.GetPropertyOfType(source, identifierText(node))
      }
      return nil
    }
  }
  return ctx.Checker.GetSymbolAtLocation(node)
}

// noDeprecatedTagOfUse returns the tag of the declaration that node uses. A call
// uses the overload it resolves to, so a tag on another one says nothing.
func noDeprecatedTagOfUse(ctx *Context, node *shimast.Node, symbol *shimast.Symbol) *shimast.Node {
  child := node
  if parent := node.Parent; parent.Kind == shimast.KindPropertyAccessExpression && parent.Name() == node {
    child = parent
  }
  child, parent := outsideWrappers(child)
  called := false
  if parent != nil {
    switch parent.Kind {
    case shimast.KindCallExpression:
      called = parent.AsCallExpression().Expression == child
    case shimast.KindNewExpression:
      called = parent.AsNewExpression().Expression == child
    case shimast.KindTaggedTemplateExpression:
      called = parent.AsTaggedTemplateExpression().Tag == child
    }
  }
  if called {
    if signature := ctx.Checker.GetResolvedSignature(parent); signature != nil && signature.Declaration() != nil {
      declaration := signature.Declaration()
      if tag := deprecatedJSDocTagOf(declaration); tag != nil {
        return tag
      }
      for _, candidate := range shimast.SymbolDeclarationsOf(symbol) {
        if candidate == declaration {
          return nil
        }
      }
    }
  }
  return findDeprecatedJSDocTag(symbol)
}

// noDeprecatedSkipIdentifier reports whether an identifier visit
// should be skipped. The skipped positions are:
//
//   - the LHS of a QualifiedName (`A.B` — only `B` resolves to the
//     referenced symbol);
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
  if parent == nil {
    return true
  }
  switch parent.Kind {
  case shimast.KindQualifiedName:
    return parent.AsQualifiedName().Left == node
  case shimast.KindImportSpecifier, shimast.KindExportSpecifier, shimast.KindImportClause,
    shimast.KindNamespaceImport, shimast.KindNamespaceExport:
    return true
  }
  for parent != nil && parent.Kind == shimast.KindPropertyAccessExpression {
    parent = parent.Parent
  }
  return parent != nil && parent.Kind == shimast.KindJsxClosingElement
}

// noDeprecatedLocationIsDeclarationName reports whether `loc` is the
// name node of one of `symbol`'s declarations — i.e. the deprecation
// marker itself rather than a reference site.
func noDeprecatedLocationIsDeclarationName(loc *shimast.Node, symbol *shimast.Symbol) bool {
  if loc == nil || symbol == nil {
    return false
  }
  for _, decl := range shimast.SymbolDeclarationsOf(symbol) {
    if decl == nil {
      continue
    }
    if decl.Name() == loc {
      return true
    }
  }
  return false
}

// findDeprecatedJSDocTag walks the symbol's declarations for a
// `@deprecated` JSDoc tag and returns the first one found.
func findDeprecatedJSDocTag(symbol *shimast.Symbol) *shimast.Node {
  if symbol == nil {
    return nil
  }
  for _, decl := range shimast.SymbolDeclarationsOf(symbol) {
    if tag := deprecatedJSDocTagOf(decl); tag != nil {
      return tag
    }
  }
  return nil
}

// deprecatedJSDocTagOf returns the `@deprecated` tag of a declaration. The
// comment above `const a = 1, { b } = c` belongs to the statement and the one
// above `export { d }` to the export declaration, so the walk climbs to them.
// It stops there: a member of a deprecated class is not deprecated itself, and
// neither is what a deprecated function declares inside.
func deprecatedJSDocTagOf(node *shimast.Node) *shimast.Node {
  for n := node; n != nil; n = n.Parent {
    for _, jsdoc := range n.JSDoc(nil) {
      data := jsdoc.AsJSDoc()
      if data == nil || data.Tags == nil {
        continue
      }
      for _, tag := range data.Tags.Nodes {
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
    if file != nil && end < len(file.Text()) && strings.IndexByte(" \t\r\n", file.Text()[end]) >= 0 {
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
