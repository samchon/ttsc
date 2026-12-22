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
//   - The implementation behind overload signatures, whose documentation comment
//     belongs to the same symbol.
//   - Documentation comments, when withComments says removeComments drops them.
//
// Function bodies are left out wherever a written type hides them.
func declarationDetails(file *shimast.SourceFile, withComments bool) string {
  d := declarationDetailer{file: file, text: file.Text()}
  if file.Statements == nil {
    return ""
  }
  for _, statement := range file.Statements.Nodes {
    d.declaration(statement)
    if withComments {
      d.documentation(statement)
    }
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
  file    *shimast.SourceFile
  text    string
  private bool
  // signature is the last function visited if it has no body.
  signature *shimast.Node
  out       strings.Builder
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
    node.ForEachChild(func(child *shimast.Node) bool {
      d.declaration(child)
      return false
    })
  case shimast.KindModuleDeclaration:
    d.declaration(node.Body())
  case shimast.KindExportAssignment:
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
    if d.implementsOverload(node) {
      d.comments(node)
    }
    d.named(node)
    for _, parameter := range node.Parameters() {
      d.named(parameter)
    }
  }
}

// named records whether node's type is written, and the source of a member
// whose type the declaration output omits.
func (d *declarationDetailer) named(node *shimast.Node) {
  if name := node.Name(); name != nil {
    d.out.WriteString(d.token(name))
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

// documentation records the comments of node and of everything below it that
// another file can reach, such as an enum member or an object's property.
func (d *declarationDetailer) documentation(node *shimast.Node) {
  if node.Kind == shimast.KindBlock && node.Parent != nil && hidesBody(node.Parent) {
    return
  }
  d.comments(node)
  node.ForEachChild(func(child *shimast.Node) bool {
    d.documentation(child)
    return false
  })
}

// implementsOverload reports whether node is the body behind the overload
// signature declared right before it, and remembers node for the next one.
func (d *declarationDetailer) implementsOverload(node *shimast.Node) bool {
  previous := d.signature
  d.signature = nil
  if node.Body() == nil {
    d.signature = node
    return false
  }
  if previous == nil || previous.Kind != node.Kind || previous.Parent != node.Parent {
    return false
  }
  left, right := previous.Name(), node.Name()
  if left == nil || right == nil {
    return left == right
  }
  return d.token(left) == d.token(right)
}

func (d *declarationDetailer) comments(node *shimast.Node) {
  for _, comment := range node.JSDoc(d.file) {
    d.out.WriteString(d.text[comment.Pos():comment.End()])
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

// token returns node's own text. A comment in front of it is no part of a name.
func (d *declarationDetailer) token(node *shimast.Node) string {
  position, end := tokenRange(d.file, node)
  if position < 0 {
    return ""
  }
  return d.text[position:end]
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
