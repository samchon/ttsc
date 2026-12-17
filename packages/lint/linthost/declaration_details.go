package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// declarationDetails describes what importers of file can observe beyond its
// declaration output, so that equal output and equal details mean equal types.
// The output leaves out:
//
//   - Whether a type is written or inferred. Control flow narrows through an
//     assertion or never-returning call only if every name in it is annotated.
//   - The types of private members, which an element access still reads.
//   - A variable initialized with require, whose module a rule can recognize.
//   - Documentation comments, when withComments says removeComments drops them.
//
// Function bodies are left out wherever a written type hides them.
func declarationDetails(file *shimast.SourceFile, withComments bool) string {
  d := declarationDetailer{file: file, text: file.Text(), withComments: withComments}
  if file.Statements == nil {
    return ""
  }
  for _, statement := range file.Statements.Nodes {
    d.declaration(statement)
  }
  if d.private {
    // A private member's type can come from a declaration the output omits.
    for _, statement := range file.Statements.Nodes {
      if statement.Kind == shimast.KindModuleDeclaration || statement.ModifierFlags()&shimast.ModifierFlagsExport == 0 {
        d.source(statement)
      }
    }
  }
  return d.out.String()
}

type declarationDetailer struct {
  file         *shimast.SourceFile
  text         string
  withComments bool
  private      bool
  out          strings.Builder
}

// declaration records one declaration and the members another file can name.
func (d *declarationDetailer) declaration(node *shimast.Node) {
  if node == nil {
    return
  }
  switch node.Kind {
  case shimast.KindVariableStatement, shimast.KindVariableDeclarationList,
    shimast.KindModuleBlock, shimast.KindClassDeclaration, shimast.KindClassExpression,
    shimast.KindInterfaceDeclaration:
    d.comments(node)
    node.ForEachChild(func(child *shimast.Node) bool {
      d.declaration(child)
      return false
    })
  case shimast.KindModuleDeclaration:
    d.comments(node)
    d.declaration(node.Body())
  case shimast.KindEnumDeclaration, shimast.KindTypeAliasDeclaration:
    d.comments(node)
  case shimast.KindExportAssignment:
    d.comments(node)
    d.declaration(node.Expression())
  case shimast.KindVariableDeclaration:
    d.named(node)
    if initializer := node.Initializer(); initializer != nil && requiresModule(initializer) {
      d.source(initializer)
    }
  case shimast.KindPropertyDeclaration, shimast.KindPropertySignature:
    d.named(node)
  case shimast.KindMethodDeclaration, shimast.KindMethodSignature,
    shimast.KindGetAccessor, shimast.KindSetAccessor, shimast.KindConstructor,
    shimast.KindFunctionDeclaration:
    d.named(node)
    for _, parameter := range node.Parameters() {
      d.named(parameter)
    }
  }
}

// named records whether node's type is written, and the source of a member
// whose type the declaration output omits.
func (d *declarationDetailer) named(node *shimast.Node) {
  d.comments(node)
  if name := node.Name(); name != nil {
    d.out.WriteString(d.span(name))
  }
  if node.Type() != nil {
    d.out.WriteByte(':')
  }
  d.out.WriteByte('\n')
  if node.ModifierFlags()&shimast.ModifierFlagsPrivate != 0 {
    d.private = true
    d.source(node)
  }
}

func (d *declarationDetailer) comments(node *shimast.Node) {
  if !d.withComments {
    return
  }
  for _, comment := range node.JSDoc(d.file) {
    d.out.WriteString(d.span(comment))
    d.out.WriteByte('\n')
  }
}

// source records node's text without the bodies a written type hides.
func (d *declarationDetailer) source(node *shimast.Node) {
  position := node.Pos()
  var cut func(*shimast.Node) bool
  cut = func(child *shimast.Node) bool {
    if child.Kind == shimast.KindBlock && child.Parent != nil && hidesBody(child.Parent) {
      d.out.WriteString(d.text[position:child.Pos()])
      position = child.End()
      return false
    }
    child.ForEachChild(cut)
    return false
  }
  node.ForEachChild(cut)
  d.out.WriteString(d.text[position:node.End()])
  d.out.WriteByte('\n')
}

func (d *declarationDetailer) span(node *shimast.Node) string {
  return strings.TrimSpace(d.text[node.Pos():node.End()])
}

// hidesBody reports whether a function's own signature fixes its type, so its
// body changes no other declaration's type.
func hidesBody(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindConstructor, shimast.KindSetAccessor, shimast.KindClassStaticBlockDeclaration:
    return true
  case shimast.KindFunctionDeclaration, shimast.KindFunctionExpression, shimast.KindArrowFunction,
    shimast.KindMethodDeclaration, shimast.KindGetAccessor:
    return node.Type() != nil
  }
  return false
}

func requiresModule(initializer *shimast.Node) bool {
  if initializer.Kind != shimast.KindCallExpression {
    return false
  }
  callee := initializer.Expression()
  return callee != nil && callee.Kind == shimast.KindIdentifier && callee.Text() == "require"
}
