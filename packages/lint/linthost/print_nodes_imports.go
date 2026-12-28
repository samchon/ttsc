package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// printSpecifiers renders the `{ a, b, c }` of an import or an export
// declaration. Each specifier flows through PrintNode, so `a as b` shapes that
// the dispatcher does not understand yet still print verbatim.
//
// Flat:    `{ a, b, c }`
//
//  Broken:  `{
//              a,
//              b,
//              c,
//           }`
//
// The open/close braces carry a single space inside in flat mode, matching
// Prettier's `bracketSpacing: true` default, and none when
// PrintOptions.TightBraces is set. Empty braces `{}` collapse cleanly.
//
// The second return value is the `covered` flag: see PrintNode.
func printSpecifiers(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  items, covered := printNodes(ctx, node.Elements())
  // AddComma honors `format.trailingComma`: named imports and exports are an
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
// to the original declaration; this printer does not call printSpecifiers.
//
// The second return value is the `covered` flag: see PrintNode.
func printImportDeclaration(ctx *PrintContext, node *shimast.Node) (Doc, bool) {
  imp := node.AsImportDeclaration()
  // Reflow a named-import clause, with or without a preceding default binding.
  // Declarations without named bindings have no supported brace-list surface
  // here; namespace bindings and attributes are handled by the guards below.
  clause := imp.ImportClause
  if clause == nil {
    return verbatimNode(ctx, node)
  }
  clauseData := clause.AsImportClause()
  nb := clauseData.NamedBindings
  if nb == nil || nb.Kind != shimast.KindNamedImports {
    // Namespace imports (`import * as ns from "x"`) have no
    // reflow surface; leave them alone.
    return verbatimNode(ctx, node)
  }
  // The minted text has no slot for attributes behind the module specifier or
  // for a modifier, which the checker, not the parser, rejects.
  if imp.Attributes != nil || node.Modifiers() != nil {
    return verbatimNode(ctx, node)
  }
  // A comment between specifiers would be dropped by the fresh separators.
  if listHasInterItemComments(ctx, nb) {
    return verbatimNode(ctx, node)
  }
  // An empty clause (`import {} from "x"`) has nothing to break.
  if len(nb.Elements()) == 0 {
    return verbatimNode(ctx, node)
  }

  // The minted prefix has no slot for a comment between the clause's first
  // token and its `{` (`import type /* c */ { … }`, `import D /* c */, { … }`).
  // Neither the scan of the declaration's children, which the clause masks, nor
  // the one that starts at the `{` sees it.
  if gapHasComment(ctx.Source, shimscanner.SkipTrivia(ctx.Source, clause.Pos()), shimscanner.SkipTrivia(ctx.Source, nb.Pos())) {
    return verbatimNode(ctx, node)
  }
  // The checker, not the parser, rejects a keyword beside a default binding or
  // `defer` beside names, so each part is kept wherever it stands.
  prefix := "import "
  if phase := clauseData.PhaseModifier; phase != shimast.KindUnknown {
    prefix += shimscanner.TokenToString(phase) + " "
  }
  if name := clause.Name(); name != nil {
    prefix += identifierText(name) + ", "
  }

  items, covered := printNodes(ctx, nb.Elements())
  moduleSpec, moduleCovered := verbatimNode(ctx, imp.ModuleSpecifier)
  covered = covered && moduleCovered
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

// sourceHasStatementTerminator reports whether the author wrote the `;` of the
// statement that ends at end. The parser folds it into the statement as the last
// token, and a statement ends where its last token does.
func sourceHasStatementTerminator(src string, end int) bool {
  return src[end-1] == ';'
}
