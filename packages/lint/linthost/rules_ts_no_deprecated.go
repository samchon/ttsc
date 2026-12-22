// typescript/no-deprecated: flag references to declarations annotated
// `@deprecated` in their JSDoc. The deprecation marker is the API
// owner's signal that a binding is on its way out; callers that keep
// reaching for it accumulate work to undo later, and the rule surfaces
// the dependency at the reference site. typescript-eslint:
// https://typescript-eslint.io/rules/no-deprecated/
//
// Type-aware. The rule visits each identifier, which every reference ends
// with: the tail of a property access, a callee, a JSX tag name. It asks the
// Checker for the symbol at the reference location, through its imports.
// When a declaration carries a `@deprecated` JSDoc tag (attached either
// to itself or to its statement — JSDoc on a VariableStatement covers
// the inner VariableDeclaration), the rule reports at the reference with
// the reason when the tag gives one. A call is judged by the overload it
// resolves to.
//
// Identifiers at a declaration-name position (`function foo`, `const foo`,
// `class Foo`, …) are skipped — they are the marker, not a reference.
package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noDeprecated struct{}

func (noDeprecated) Name() string { return "typescript/no-deprecated" }
func (noDeprecated) NeedsTypeChecker() bool {
  return true
}
func (noDeprecated) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindIdentifier}
}
func (noDeprecated) Check(ctx *Context, node *shimast.Node) {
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
  message := "`" + identifierText(node) + "` is deprecated."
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
      return ctx.Checker.GetPropertyOfType(ctx.Checker.GetTypeAtLocation(parent.Parent), identifierText(node))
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
  switch parent.Kind {
  case shimast.KindCallExpression, shimast.KindNewExpression:
    called = parent.Expression() == child
  case shimast.KindTaggedTemplateExpression:
    called = parent.AsTaggedTemplateExpression().Tag == child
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
  switch parent.Kind {
  case shimast.KindQualifiedName:
    return parent.AsQualifiedName().Left == node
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

// findDeprecatedJSDocTag walks the symbol's declarations for a
// `@deprecated` JSDoc tag and returns the first one found.
func findDeprecatedJSDocTag(symbol *shimast.Symbol) *shimast.Node {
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
