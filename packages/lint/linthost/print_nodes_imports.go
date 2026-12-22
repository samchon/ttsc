package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// printNamedImports renders `{ a, b, c }` inside an import declaration.
// Each specifier flows through PrintNode, so `a as b` shapes that the
// dispatcher does not understand yet still print verbatim.
//
// Flat:    `{ a, b, c }`
//
//  Broken:  `{
//              a,
//              b,
//              c,
//           }`
//
// The open/close braces always carry a single space inside in flat
// mode, matching Prettier's `bracketSpacing: true` default for import
// declarations (which is hard-coded; Prettier ignores `bracketSpacing`
// for imports). Empty named imports `{}` collapse cleanly.
//
// The second return value is the `covered` flag: see PrintNode.
func printNamedImports(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  ni := node.AsNamedImports()
  if ni == nil || ni.Elements == nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  items := make([]Doc, 0, len(ni.Elements.Nodes))
  covered := true
  for _, spec := range ni.Elements.Nodes {
    if spec == nil {
      return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
    }
    doc, childCovered := PrintNode(ctx, spec)
    covered = covered && childCovered
    items = append(items, doc)
  }
  // AddComma honors `format.trailingComma`: named imports are an
  // ES5-permitted comma position, so "all" and "es5" both keep the
  // trailing comma; only "none" drops it.
  return printList(ctx, listShape{
    OpenTok:  "{",
    CloseTok: "}",
    Items:    items,
    Space:    true,
    AddComma: ctx.allowsEs5TrailingComma(),
  }), covered
}

// printNamedExports renders `export { a, b }`. The shape is identical
// to NamedImports; only the surrounding declaration differs.
//
// The second return value is the `covered` flag: see PrintNode.
func printNamedExports(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  ne := node.AsNamedExports()
  if ne == nil || ne.Elements == nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  items := make([]Doc, 0, len(ne.Elements.Nodes))
  covered := true
  for _, spec := range ne.Elements.Nodes {
    if spec == nil {
      return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
    }
    doc, childCovered := PrintNode(ctx, spec)
    covered = covered && childCovered
    items = append(items, doc)
  }
  // AddComma honors `format.trailingComma`: named exports are an
  // ES5-permitted comma position, so "all" and "es5" both keep the
  // trailing comma; only "none" drops it.
  return printList(ctx, listShape{
    OpenTok:  "{",
    CloseTok: "}",
    Items:    items,
    Space:    true,
    AddComma: ctx.allowsEs5TrailingComma(),
  }), covered
}

// printImportDeclaration reconstructs a named-import declaration in one
// list group, dispatching each named specifier and copying the module
// specifier verbatim. The default binding, when present, joins the prefix.
// Default-only, namespace, side-effect and attributed imports fall back
// to the original declaration; this printer does not call printNamedImports.
//
// The second return value is the `covered` flag: see PrintNode.
func printImportDeclaration(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  if node == nil {
    return Doc{}, true
  }
  imp := node.AsImportDeclaration()
  if imp == nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  // Reflow a named-import clause, with or without a preceding default binding.
  // Declarations without named bindings have no supported brace-list surface
  // here; namespace bindings and attributes are handled by the guards below.
  clause := imp.ImportClause
  if clause == nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  clauseData := clause.AsImportClause()
  if clauseData == nil || clauseData.NamedBindings == nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  nb := clauseData.NamedBindings
  if nb.Kind != shimast.KindNamedImports {
    // Namespace imports (`import * as ns from "x"`) have no
    // reflow surface; leave them alone.
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  // AttributeClause (`with { ... }` / `assert { ... }`) lives after
  // the module specifier. Fall back to verbatim when present so we
  // don't drop attributes silently.
  if imp.Attributes != nil {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  // A comment between specifiers would be dropped by the fresh separators.
  if listHasInterItemComments(ctx, nb) {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  ni := nb.AsNamedImports()
  // An empty clause (`import {} from "x"`) has nothing to break.
  if ni == nil || ni.Elements == nil || len(ni.Elements.Nodes) == 0 {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }

  // The minted prefix has no slot for a comment between the clause's first
  // token and its `{` (`import type /* c */ { … }`, `import D /* c */, { … }`).
  // Neither the scan of the declaration's children, which the clause masks, nor
  // the one that starts at the `{` sees it.
  if gapHasComment(ctx.Source, shimscanner.SkipTrivia(ctx.Source, clause.Pos()), shimscanner.SkipTrivia(ctx.Source, nb.Pos())) {
    return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
  }
  // The checker, not the parser, rejects a keyword beside a default binding or
  // `defer` beside names, so each part is kept wherever it stands.
  prefix := "import "
  switch clauseData.PhaseModifier {
  case shimast.KindTypeKeyword:
    prefix += "type "
  case shimast.KindDeferKeyword:
    prefix += "defer "
  }
  if name := clause.Name(); name != nil {
    prefix += identifierText(name) + ", "
  }

  items := make([]Doc, 0, len(ni.Elements.Nodes))
  covered := true
  for _, spec := range ni.Elements.Nodes {
    if spec == nil {
      return verbatim(ctx, node), !nodeSpansMultipleLines(ctx, node)
    }
    doc, childCovered := PrintNode(ctx, spec)
    covered = covered && childCovered
    items = append(items, doc)
  }

  moduleSpec := verbatim(ctx, imp.ModuleSpecifier)
  covered = covered && !nodeSpansMultipleLines(ctx, imp.ModuleSpecifier)
  suffixParts := []Doc{Text(" from "), moduleSpec}
  if sourceHasStatementTerminator(ctx.Source, node.End()) {
    // Preserve the user's terminator decision. Emitting `;` unconditionally
    // would collide with `format/semi`'s zero-width insert and produce `;;`.
    suffixParts = append(suffixParts, Text(";"))
  }

  // The whole declaration renders as one Group via Prefix/Suffix, so the
  // named-brace break decision counts the ` from "..."` tail: a brace that
  // fits but whose declaration line overflows still breaks, and a
  // default-combined import breaks its brace too.
  return printList(ctx, listShape{
    Prefix:   Text(prefix),
    OpenTok:  "{",
    CloseTok: "}",
    Items:    items,
    Space:    true,
    AddComma: ctx.allowsEs5TrailingComma(),
    Suffix:   Concat(suffixParts...),
  }), covered
}

// sourceHasStatementTerminator reports whether the last non-trivia
// byte at or before `end` is `;`. TypeScript-Go's parser folds an
// optional trailing semicolon into the statement's End(), so this
// check tells the printer whether the user wrote one.
//
// Trailing block comments (`import { … } from "x" /* tail */;`) sit
// between the module specifier and the `;`. The backward walk must
// step past them; otherwise the helper sees `/` from `*/` and
// concludes "no terminator".
func sourceHasStatementTerminator(src string, end int) bool {
  i := end - 1
  for i >= 0 {
    c := src[i]
    if c == ' ' || c == '\t' || c == '\r' || c == '\n' {
      i--
      continue
    }
    if c == ';' {
      return true
    }
    // Skip a trailing block comment: walk back past `*/`...`/*`.
    if c == '/' && i-1 >= 0 && src[i-1] == '*' {
      j := i - 2
      for j-1 >= 0 && !(src[j-1] == '/' && src[j] == '*') {
        j--
      }
      if j-1 < 0 {
        return false
      }
      i = j - 2
      continue
    }
    return false
  }
  return false
}
