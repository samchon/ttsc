// unicorn/prefer-export-from: `export { a } from "b"` passes a value on in one
// statement, where an import and an export take two and a binding that nothing
// else may need.
//
// The rule reports each place that exports an imported name again: a specifier
// of `export { a }`, `export default a`, and `export const b = a` when nothing
// in the file reads `b`. A namespace has no form for a default export, so
// `export default ns` passes, and so does the import of a name that the file
// declares a second time. With the option `ignoreUsedVariables`, an import
// passes as a whole when one of its names has another use.
//
// The fix writes the name into an `export … from` of the same module and
// attributes, or a new one in place of the export. It takes the import away with
// its last use, unless only a type is exported from an import of values. A
// comment that would be lost withholds the fix.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-export-from.md
package linthost

import (
  "cmp"
  "encoding/json"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

type unicornPreferExportFrom struct{ optionsRule }

var unicornPreferExportFromOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (ignoreUsed bool, err error) {
  err = readRuleObject(raw, map[string]func(json.RawMessage) error{"ignoreUsedVariables": booleanOption(&ignoreUsed)})
  return ignoreUsed, err
})

func (unicornPreferExportFrom) Name() string { return "unicorn/prefer-export-from" }
func (unicornPreferExportFrom) ValidateOptions(raw json.RawMessage) error {
  _, err := unicornPreferExportFromOptionsCache.get(raw)
  return err
}
func (unicornPreferExportFrom) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

// unicornImportedName is one name that an import declares.
type unicornImportedName struct {
  // name is the declared identifier, and node the specifier around it. The
  // clause is the node of a default import.
  name, node, declaration *shimast.Node
  // exported is the name in the other module. A namespace has none.
  exported    string
  text        string
  isNamespace bool
  isType      bool
}

// unicornReExport is a place that exports an imported name again.
type unicornReExport struct {
  // node is reported: the statement, or a specifier in it.
  node, statement *shimast.Node
  name, text      string
  isType          bool
}

func (unicornPreferExportFrom) Check(ctx *Context, node *shimast.Node) {
  ignoreUsed, err := unicornPreferExportFromOptionsCache.getForContext(ctx)
  if err != nil {
    return
  }
  imports, declared := [][]unicornImportedName{}, map[string]int{}
  for _, statement := range node.Statements() {
    if statement.Kind == shimast.KindImportDeclaration {
      names := unicornImportedNames(ctx, statement)
      for _, imported := range names {
        declared[identifierText(imported.name)]++
      }
      if len(names) != 0 {
        imports = append(imports, names)
      }
    }
  }
  if len(imports) == 0 {
    return
  }
  for _, statement := range node.Statements() {
    if statement.Kind == shimast.KindVariableStatement {
      for _, declaration := range statement.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes {
        for _, name := range bindingIdentifierNodes(declaration.Name()) {
          declared[identifierText(name)]++
        }
      }
    } else if name := identifierText(statement.Name()); name != "" {
      declared[name]++
    }
  }
  uses := unicornUsesOf(ctx, node, declared)

  type finding struct {
    exported    unicornReExport
    edits       []TextEdit
    isSuggested bool
  }
  findings := []finding{}
  for _, names := range imports {
    isUsed, isUnread := false, false
    found := []finding{}
    for _, imported := range names {
      if declared[identifierText(imported.name)] != 1 {
        found = nil
        isUsed = true
        break
      }
      own := uses[imported.name]
      isUnread = isUnread || len(own) == 0
      for _, use := range own {
        exported, ok := unicornReExportAt(use, declared, uses)
        if !ok || imported.isNamespace && exported.name == "default" {
          isUsed = isUsed || ignoreUsed
          continue
        }
        found = append(found, finding{exported: exported, edits: unicornReExportEdits(ctx, node.Statements(), names, imported, exported, len(own) == 1)})
      }
    }
    if isUsed {
      continue
    }
    for _, one := range found {
      one.isSuggested = ignoreUsed && isUnread
      findings = append(findings, one)
    }
  }
  slices.SortFunc(findings, func(a, b finding) int { return cmp.Compare(a.exported.node.Pos(), b.exported.node.Pos()) })
  for _, one := range findings {
    message := "Use `export…from` to re-export `" + one.exported.text + "`."
    if one.isSuggested {
      ctx.ReportSuggestion(one.exported.node, message, "Switch to `export…from`.", one.edits...)
    } else {
      ctx.ReportFix(one.exported.node, message, one.edits...)
    }
  }
}

// unicornImportedNames returns the names that an import declares. One that
// defers its module has no `export … from`.
func unicornImportedNames(ctx *Context, declaration *shimast.Node) []unicornImportedName {
  if declaration.AsImportDeclaration().ImportClause == nil {
    return nil
  }
  clause := declaration.AsImportDeclaration().ImportClause.AsImportClause()
  if clause.PhaseModifier != shimast.KindUnknown && clause.PhaseModifier != shimast.KindTypeKeyword {
    return nil
  }
  isType, names := clause.PhaseModifier == shimast.KindTypeKeyword, []unicornImportedName{}
  if clause.Name() != nil {
    names = append(names, unicornImportedName{
      name: clause.Name(), node: clause.AsNode(), declaration: declaration, exported: "default", text: "default", isType: isType,
    })
  }
  if clause.NamedBindings == nil {
    return names
  }
  if clause.NamedBindings.Kind == shimast.KindNamespaceImport {
    return append(names, unicornImportedName{
      name: clause.NamedBindings.Name(), node: clause.NamedBindings, declaration: declaration, isNamespace: true, isType: isType,
    })
  }
  for _, specifier := range clause.NamedBindings.Elements() {
    exported := specifier.PropertyNameOrName()
    names = append(names, unicornImportedName{
      name: specifier.Name(), node: specifier, declaration: declaration,
      exported: shimast.NodeText(exported), text: nodeText(ctx.File, exported), isType: isType || specifier.AsImportSpecifier().IsTypeOnly,
    })
  }
  return names
}

// unicornUsesOf returns the identifiers that stand for each binding with one of
// the names, by the name in its declaration. A use in a comment counts, since
// the comment would name nothing without the binding.
func unicornUsesOf(ctx *Context, file *shimast.Node, names map[string]int) map[*shimast.Node][]*shimast.Node {
  scopes, uses := lexicalScopesOf(ctx, file), map[*shimast.Node][]*shimast.Node{}
  walkDescendantsWithJSDoc(file, func(node *shimast.Node) {
    if node.Kind != shimast.KindIdentifier || names[identifierText(node)] == 0 || !unicornMayNameABinding(node) {
      return
    }
    if binding := scopes.bindingMeantBy(node); binding != nil {
      uses[binding.name] = append(uses[binding.name], node)
    }
  })
  return uses
}

// unicornMayNameABinding reports whether an identifier stands for a value or a
// type of the scopes around it. A position that it does not know counts as one.
func unicornMayNameABinding(node *shimast.Node) bool {
  switch parent := node.Parent; parent.Kind {
  case shimast.KindPropertyAccessExpression:
    return parent.Expression() == node
  case shimast.KindQualifiedName:
    return parent.AsQualifiedName().Left == node
  case shimast.KindBindingElement:
    return parent.Initializer() == node
  case shimast.KindShorthandPropertyAssignment:
    return true
  case shimast.KindExportSpecifier:
    return parent.Parent.Parent.AsExportDeclaration().ModuleSpecifier == nil && parent.PropertyNameOrName() == node
  case shimast.KindImportSpecifier, shimast.KindLabeledStatement, shimast.KindBreakStatement, shimast.KindContinueStatement:
    return false
  default:
    return parent.Name() != node
  }
}

// unicornReExportAt returns what use exports, when it stands in an export of the
// file that does nothing else.
func unicornReExportAt(use *shimast.Node, declared map[string]int, uses map[*shimast.Node][]*shimast.Node) (unicornReExport, bool) {
  if specifier := use.Parent; specifier.Kind == shimast.KindExportSpecifier {
    statement := specifier.Parent.Parent
    return unicornReExport{
      node: specifier, statement: statement,
      name: shimast.NodeText(specifier.Name()), text: nodeText(shimast.GetSourceFileOfNode(use), specifier.Name()),
      isType: specifier.AsExportSpecifier().IsTypeOnly || statement.AsExportDeclaration().IsTypeOnly,
    }, statement.Parent.Kind == shimast.KindSourceFile
  }
  switch parent := skipParents(use).Parent; parent.Kind {
  case shimast.KindExportAssignment:
    return unicornReExport{node: parent, statement: parent, name: "default", text: "default"},
      !parent.AsExportAssignment().IsExportEquals && parent.Parent.Kind == shimast.KindSourceFile
  case shimast.KindVariableDeclaration:
    name, statement := identifierText(parent.Name()), parent.Parent.Parent
    return unicornReExport{node: statement, statement: statement, name: name, text: name},
      name != "" && parent.Type() == nil && shimast.IsConst(parent.Parent) && len(parent.Parent.AsVariableDeclarationList().Declarations.Nodes) == 1 &&
        statement.Kind == shimast.KindVariableStatement && statement.ModifierFlags()&shimast.ModifierFlagsExport != 0 &&
        statement.Parent.Kind == shimast.KindSourceFile && declared[name] == 1 && len(uses[parent.Name()]) == 0
  }
  return unicornReExport{}, false
}

// unicornReExportEdits returns the edits that export the name straight from its
// module, or nil when they would lose a comment. The import, whose names are
// given, is written anew also when it stays as it is, so that a run takes one of
// its exports at a time and the last one finds the import without another use.
func unicornReExportEdits(ctx *Context, statements []*shimast.Node, names []unicornImportedName, imported unicornImportedName, exported unicornReExport, isLastUse bool) []TextEdit {
  source := ctx.File.Text()
  if touchesSyntaxError(ctx.File, imported.declaration) || touchesSyntaxError(ctx.File, exported.statement) {
    return nil
  }
  isType := imported.isType || exported.isType
  specifier := exported.text
  if exported.name != imported.exported {
    specifier = imported.text + " as " + exported.text
  }
  target := (*shimast.Node)(nil)
  if !imported.isNamespace {
    target = unicornExportFromOf(ctx, statements, imported.declaration, isType)
  }
  if isType && (target == nil || !target.AsExportDeclaration().IsTypeOnly) {
    specifier = "type " + specifier
  }

  // The statement that exports.
  statementStart, statementEnd := tokenRange(ctx.File, exported.statement)
  var edits []TextEdit
  lost := []int{statementStart, statementEnd}
  isWhole := exported.node == exported.statement
  if !isWhole {
    specifiers := exported.node.Parent.Elements()
    isWhole = len(specifiers) == 1
    if !isWhole {
      cut := unicornListCut(ctx, specifiers, exported.node)
      lost = []int{cut.Pos, cut.End}
      edits = append(edits, cut)
    }
  }
  if hasCommentBetween(source, lost[0], lost[1]) {
    return nil
  }
  switch {
  case target != nil:
    if isWhole {
      edits = append(edits, TextEdit{Pos: statementStart, End: unicornStatementCutEnd(source, statementStart, statementEnd)})
    }
    edits = append(edits, unicornExportInto(source, target, specifier))
  default:
    clause := "{ " + specifier + " }"
    if imported.isNamespace {
      clause = "* as " + exported.text
      if isType {
        clause = "type " + clause
      }
    }
    declaration := "export " + clause + " " + unicornModuleOf(source, imported.declaration)
    if source[statementEnd-1] == ';' || source[imported.declaration.End()-1] == ';' {
      declaration += ";"
    }
    if isWhole {
      edits = append(edits, TextEdit{Pos: statementStart, End: statementEnd, Text: declaration})
    } else {
      edits = append(edits, TextEdit{Pos: statementEnd, End: statementEnd, Text: lineBreakOf(source) + declaration})
    }
  }

  // The import.
  start, end := tokenRange(ctx.File, imported.declaration)
  if !isLastUse || exported.isType && !imported.isType {
    return append(edits, TextEdit{Pos: start, End: end, Text: source[start:end]})
  }
  if len(names) == 1 {
    if hasCommentBetween(source, start, imported.declaration.AsImportDeclaration().ImportClause.End()) {
      return nil
    }
    return append(edits, TextEdit{Pos: start, End: unicornStatementCutEnd(source, start, end)})
  }
  cut := unicornImportedNameCut(ctx, names, imported)
  if hasCommentBetween(source, cut.Pos, cut.End) {
    return nil
  }
  return append(edits, TextEdit{Pos: start, End: end, Text: source[start:cut.Pos] + source[cut.End:end]})
}

// unicornExportFromOf returns the `export { … } from` that can take another name
// of the imported module, or nil. A type prefers one that exports types.
func unicornExportFromOf(ctx *Context, statements []*shimast.Node, declaration *shimast.Node, isType bool) *shimast.Node {
  attributes := func(node *shimast.Node) string {
    if node == nil {
      return ""
    }
    return nodeText(ctx.File, node)
  }
  wanted := declaration.AsImportDeclaration()
  var found *shimast.Node
  for _, statement := range statements {
    if statement.Kind != shimast.KindExportDeclaration {
      continue
    }
    export := statement.AsExportDeclaration()
    if export.ModuleSpecifier == nil || export.ExportClause == nil || export.ExportClause.Kind != shimast.KindNamedExports ||
      stringLiteralText(export.ModuleSpecifier) != stringLiteralText(wanted.ModuleSpecifier) ||
      attributes(export.Attributes) != attributes(wanted.Attributes) || touchesSyntaxError(ctx.File, statement) {
      continue
    }
    if export.IsTypeOnly && isType {
      return statement
    }
    if !export.IsTypeOnly && found == nil {
      found = statement
    }
  }
  return found
}

// unicornExportInto returns the edit that adds specifier to an export.
func unicornExportInto(source string, export *shimast.Node, specifier string) TextEdit {
  clause := export.AsExportDeclaration().ExportClause
  if specifiers := clause.Elements(); len(specifiers) != 0 {
    end := specifiers[len(specifiers)-1].End()
    return TextEdit{Pos: end, End: end, Text: ", " + specifier}
  }
  inside := shimscanner.SkipTrivia(source, clause.Pos()) + 1
  return TextEdit{Pos: inside, End: inside, Text: " " + specifier + " "}
}

// unicornModuleOf returns the part of an import from the word `from` on,
// without its semicolon.
func unicornModuleOf(source string, declaration *shimast.Node) string {
  from := shimscanner.SkipTrivia(source, declaration.AsImportDeclaration().ImportClause.End())
  return strings.TrimRight(strings.TrimSuffix(source[from:declaration.End()], ";"), " \t\r\n")
}

// unicornImportedNameCut returns the range that takes one of several names out
// of an import.
func unicornImportedNameCut(ctx *Context, names []unicornImportedName, imported unicornImportedName) TextEdit {
  clause := imported.declaration.AsImportDeclaration().ImportClause.AsImportClause()
  if imported.name == clause.Name() {
    start, _ := tokenRange(ctx.File, imported.name)
    next, _ := tokenRange(ctx.File, clause.NamedBindings)
    return TextEdit{Pos: start, End: next}
  }
  if clause.Name() != nil && len(names) == 2 {
    return TextEdit{Pos: clause.Name().End(), End: clause.NamedBindings.End()}
  }
  return unicornListCut(ctx, clause.NamedBindings.Elements(), imported.node)
}

// unicornListCut returns the range that takes node with one comma out of a list
// of several nodes.
func unicornListCut(ctx *Context, nodes []*shimast.Node, node *shimast.Node) TextEdit {
  if index := slices.Index(nodes, node); index > 0 {
    return TextEdit{Pos: nodes[index-1].End(), End: node.End()}
  }
  start, _ := tokenRange(ctx.File, node)
  next, _ := tokenRange(ctx.File, nodes[1])
  return TextEdit{Pos: start, End: next}
}

// unicornStatementCutEnd returns where the range that takes a statement away
// ends: behind its line break when it has its lines for itself.
func unicornStatementCutEnd(source string, start, end int) int {
  behind := end
  for behind < len(source) && (source[behind] == ' ' || source[behind] == '\t') {
    behind++
  }
  if start != 0 && source[start-1] != '\n' {
    return end
  }
  switch {
  case strings.HasPrefix(source[behind:], "\r\n"):
    return behind + 2
  case strings.HasPrefix(source[behind:], "\n"):
    return behind + 1
  }
  return behind
}

func init() {
  Register(unicornPreferExportFrom{})
}
