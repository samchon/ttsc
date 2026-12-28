// unicorn/prefer-export-from: `export { a } from "b"` passes a value on in one
// statement, where an import and an export take two and a binding that nothing
// else may need.
//
// The rule reports each place that exports an imported name again: a specifier
// of `export { a }`, `export default a`, and `export const b = a` when nothing
// in the file reads `b`. A namespace has no form for a default export, so
// `export default ns` passes, and so does the import of a name that the file
// declares a second time.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-export-from.md
package linthost

import (
  "cmp"
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferExportFrom struct{}

func (unicornPreferExportFrom) Name() string { return "unicorn/prefer-export-from" }
func (unicornPreferExportFrom) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

// unicornReExport is a place that exports an imported name again.
type unicornReExport struct {
  // node is reported: the statement, or a specifier in it.
  node *shimast.Node
  // name is what it exports, and text how the source writes it.
  name, text string
}

func (unicornPreferExportFrom) Check(ctx *Context, node *shimast.Node) {
  imports, declared := [][]*shimast.Node{}, map[string]int{}
  for _, statement := range node.Statements() {
    if statement.Kind == shimast.KindImportDeclaration {
      names := unicornImportedNames(statement)
      for _, name := range names {
        declared[identifierText(name)]++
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

  findings := []unicornReExport{}
  for _, names := range imports {
    if slices.ContainsFunc(names, func(name *shimast.Node) bool { return declared[identifierText(name)] != 1 }) {
      continue
    }
    for _, name := range names {
      for _, use := range uses[name] {
        exported, ok := unicornReExportAt(use, declared, uses)
        if ok && !(name.Parent.Kind == shimast.KindNamespaceImport && exported.name == "default") {
          findings = append(findings, exported)
        }
      }
    }
  }
  slices.SortFunc(findings, func(a, b unicornReExport) int { return cmp.Compare(a.node.Pos(), b.node.Pos()) })
  for _, exported := range findings {
    ctx.Report(exported.node, "Use `export…from` to re-export `"+exported.text+"`.")
  }
}

// unicornImportedNames returns the names that an import declares. One that
// defers its module has no `export … from`.
func unicornImportedNames(declaration *shimast.Node) []*shimast.Node {
  if declaration.AsImportDeclaration().ImportClause == nil {
    return nil
  }
  clause, names := declaration.AsImportDeclaration().ImportClause.AsImportClause(), []*shimast.Node{}
  if clause.PhaseModifier != shimast.KindUnknown && clause.PhaseModifier != shimast.KindTypeKeyword {
    return nil
  }
  if clause.Name() != nil {
    names = append(names, clause.Name())
  }
  if clause.NamedBindings == nil {
    return names
  }
  if clause.NamedBindings.Kind == shimast.KindNamespaceImport {
    return append(names, clause.NamedBindings.Name())
  }
  for _, specifier := range clause.NamedBindings.Elements() {
    names = append(names, specifier.Name())
  }
  return names
}

// unicornUsesOf returns the identifiers that stand for each binding with one of
// the names, by the name in its declaration. A use in a comment counts, since
// the comment would name nothing without the binding.
func unicornUsesOf(ctx *Context, file *shimast.Node, names map[string]int) map[*shimast.Node][]*shimast.Node {
  scopes, uses := lexicalScopesOf(ctx, file), map[*shimast.Node][]*shimast.Node{}
  walkDescendantsWithJSDoc(file, func(node *shimast.Node) {
    if node.Kind != shimast.KindIdentifier || names[identifierText(node)] == 0 || !isBindingReference(node) {
      return
    }
    if binding := scopes.bindingMeantBy(node); binding != nil {
      uses[binding.name] = append(uses[binding.name], node)
    }
  })
  return uses
}

// unicornReExportAt returns what use exports, when it stands in an export of the
// file that does nothing else.
func unicornReExportAt(use *shimast.Node, declared map[string]int, uses map[*shimast.Node][]*shimast.Node) (unicornReExport, bool) {
  if specifier := use.Parent; specifier.Kind == shimast.KindExportSpecifier {
    return unicornReExport{
      node: specifier, name: shimast.NodeText(specifier.Name()), text: nodeText(shimast.GetSourceFileOfNode(use), specifier.Name()),
    }, specifier.Parent.Parent.Parent.Kind == shimast.KindSourceFile
  }
  switch parent := skipParents(use).Parent; parent.Kind {
  case shimast.KindExportAssignment:
    return unicornReExport{node: parent, name: "default", text: "default"},
      !parent.AsExportAssignment().IsExportEquals && parent.Parent.Kind == shimast.KindSourceFile
  case shimast.KindVariableDeclaration:
    name, statement := identifierText(parent.Name()), parent.Parent.Parent
    return unicornReExport{node: statement, name: name, text: name},
      name != "" && parent.Type() == nil && shimast.IsConst(parent.Parent) && len(parent.Parent.AsVariableDeclarationList().Declarations.Nodes) == 1 &&
        statement.Kind == shimast.KindVariableStatement && statement.ModifierFlags()&shimast.ModifierFlagsExport != 0 &&
        statement.Parent.Kind == shimast.KindSourceFile && declared[name] == 1 && len(uses[parent.Name()]) == 0
  }
  return unicornReExport{}, false
}

func init() {
  Register(unicornPreferExportFrom{})
}
