package graph

import (
  "encoding/json"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// collectObjectMembers records the direct, statically named members of the
// object literal bound by declaration on the variable node Build already owns.
// The AST is the structure oracle: no source text, brace counter, or regex is
// involved in deciding which properties belong to the outer object.
//
// A name can be declared twice with `var`. The first declaration alone names the
// members of the variable, but forEachObjectDeclaration walks the literal of
// each one, so the properties of each one are nodes.
func (g *Graph) collectObjectMembers(path string, declaration *shimast.Node) {
  object := objectLiteralInitializer(declaration.Initializer())
  if object == nil || declaration.Symbol() == nil {
    return
  }
  for _, property := range object.Properties.Nodes {
    collectObjectDeclaration(g, path, property)
  }
  node := g.Nodes[nodeID(path, qualifiedName(declaration.Symbol()), NodeVariable)]
  if node == nil || node.Pos != declaration.Pos() || node.End != declaration.End() {
    return
  }
  members := make([]ObjectMember, 0, len(object.Properties.Nodes))
  for _, property := range object.Properties.Nodes {
    name, kind, ok := objectMemberIdentity(property)
    if !ok {
      continue
    }
    signatureEnd, signatureBoundary, signatureTokenLen := objectMemberSignatureSpan(property)
    members = append(members, ObjectMember{
      Name:              name,
      Kind:              kind,
      Pos:               property.Pos(),
      End:               property.End(),
      SignatureEnd:      signatureEnd,
      SignatureBoundary: signatureBoundary,
      SignatureTokenLen: signatureTokenLen,
    })
  }
  if len(members) > 0 {
    node.ObjectMembers = members
  }
}

// collectObjectDeclaration indexes each statically named property under its
// lexical binding. Nested literals use their property as the next owner; a
// dynamic key or unbound literal supplies no stable declaration identity.
func collectObjectDeclaration(g *Graph, path string, property *shimast.Node) {
  name, ok := objectDeclarationName(property)
  if !ok {
    return
  }
  _, kind, _ := objectMemberIdentity(property)
  putDeclaredNode(g, path, name, kind, property)
  collectClosures(g, path, property)
  if property.Kind == shimast.KindPropertyAssignment {
    if object := objectLiteralInitializer(property.Initializer()); object != nil {
      for _, child := range object.Properties.Nodes {
        collectObjectDeclaration(g, path, child)
      }
    }
  }
}

// objectDeclarationName follows AST ownership to a named variable rather than
// using the binder's anonymous object-type symbol as a public name. Every
// segment must be statically declared; aliases resolve to these same nodes.
func objectDeclarationName(property *shimast.Node) (string, bool) {
  if property.Parent == nil || property.Parent.Kind != shimast.KindObjectLiteralExpression {
    return "", false
  }
  name, _, ok := objectMemberIdentity(property)
  if !ok {
    return "", false
  }
  switch owner := wrappedParent(property.Parent); owner.Kind {
  case shimast.KindVariableDeclaration:
    if owner.Symbol() != nil {
      return appendObjectMemberName(qualifiedName(owner.Symbol()), name), true
    }
  case shimast.KindPropertyAssignment:
    if prefix, ok := objectDeclarationName(owner); ok {
      return appendObjectMemberName(prefix, name), true
    }
  }
  return "", false
}

// appendObjectMemberName keeps lexical member segments distinct from nested
// ownership. JSON bracket spelling quotes empty keys and reserved dot/bracket
// characters, so literal text cannot impersonate another ownership boundary. A
// byte that is no UTF-8 stays as it is, as in a plain segment: JSON would make
// two keys equal, and nodeID quotes it.
func appendObjectMemberName(owner, name string) string {
  if name == "" || strings.ContainsAny(name, ".[]") {
    quoted := rewriteText(name, func(run string) string {
      encoded, _ := json.Marshal(run)
      return string(encoded[1 : len(encoded)-1])
    }, func(value byte) string { return string([]byte{value}) })
    return owner + `["` + quoted + `"]`
  }
  return owner + "." + name
}

// forEachObjectDeclaration attributes relationships to the same static members
// indexed by collectObjectDeclaration. The variable's existing aggregate walk
// remains available alongside precise member queries.
func forEachObjectDeclaration(path string, initializer *shimast.Node, fn func(string, *shimast.Node)) {
  object := objectLiteralInitializer(initializer)
  if object == nil {
    return
  }
  for _, property := range object.Properties.Nodes {
    name, ok := objectDeclarationName(property)
    if !ok {
      continue
    }
    _, kind, _ := objectMemberIdentity(property)
    fn(nodeID(path, name, kind), property)
    forEachClosureIn(path, property, fn)
    if property.Kind == shimast.KindPropertyAssignment {
      forEachObjectDeclaration(path, property.Initializer(), fn)
    }
  }
}

// objectMemberSignatureSpan finds the AST boundary after which source belongs to
// a value body rather than the member outline. It keeps compact scalar
// initializers such as `real: 1`, but stops before function bodies, arrow
// expressions, nested object members, and array contents can be copied onto the
// wire.
func objectMemberSignatureSpan(property *shimast.Node) (end int, boundary bool, tokenLen int) {
  end = property.End()
  candidate, found := declarationBodyBoundary(property)
  if !found || candidate.end <= property.Pos() || candidate.end > end {
    return end, false, 0
  }
  return candidate.end, true, candidate.tokenLen
}

type signatureBoundary struct {
  end      int
  tokenLen int
}

// declarationBodyBoundary finds where a declaration's own body opens: the block
// of a function, the brace of a class, or the first body inside the value that a
// variable, property or parameter starts with. What stands before the body
// belongs to the head, also an object in a decorator, a default parameter or a
// class expression in a heritage clause (samchon/ttsc#3839).
//
// Interfaces, enums and type aliases have no implementation to leave out, and
// report no boundary like a function without a body.
func declarationBodyBoundary(declaration *shimast.Node) (signatureBoundary, bool) {
  switch declaration.Kind {
  case shimast.KindFunctionDeclaration, shimast.KindMethodDeclaration, shimast.KindConstructor,
    shimast.KindGetAccessor, shimast.KindSetAccessor:
    return blockBoundary(declaration.Body())
  case shimast.KindClassDeclaration:
    // The member list starts behind the brace. The parser gives a class without
    // one a missing list, which starts elsewhere.
    brace := declaration.AsClassDeclaration().Members.Pos() - 1
    text := shimast.GetSourceFileOfNode(declaration).Text()
    if brace < 0 || text[brace] != '{' {
      return signatureBoundary{}, false
    }
    return signatureBoundary{end: brace, tokenLen: 1}, true
  case shimast.KindVariableDeclaration, shimast.KindPropertyDeclaration, shimast.KindParameter,
    shimast.KindPropertyAssignment:
    if value := declaration.Initializer(); value != nil {
      return valueBodyBoundary(value)
    }
  }
  return signatureBoundary{}, false
}

// valueBodyBoundary finds the first body inside an expression. A block appears
// there only as the body of a function or below a class or an object, so each of
// those answers for its blocks.
func valueBodyBoundary(value *shimast.Node) (boundary signatureBoundary, found bool) {
  switch value.Kind {
  case shimast.KindArrowFunction:
    return signatureBoundary{end: value.AsArrowFunction().EqualsGreaterThanToken.End()}, true
  case shimast.KindFunctionExpression:
    return blockBoundary(value.Body())
  case shimast.KindObjectLiteralExpression, shimast.KindArrayLiteralExpression:
    return signatureBoundary{end: value.Pos(), tokenLen: 1}, true
  case shimast.KindClassExpression:
    return signatureBoundary{end: value.Pos(), tokenLen: len("class")}, true
  }
  // ForEachChild visits source order, so the first body boundary is the earliest
  // and later children cannot improve the outline cut.
  value.ForEachChild(func(child *shimast.Node) bool {
    boundary, found = valueBodyBoundary(child)
    return found
  })
  return boundary, found
}

// blockBoundary is the boundary of a function's body, which an overload, an
// ambient or an abstract declaration does not have.
func blockBoundary(body *shimast.Node) (signatureBoundary, bool) {
  if body == nil {
    return signatureBoundary{}, false
  }
  return signatureBoundary{end: body.Pos(), tokenLen: 1}, true
}

// objectLiteralInitializer unwraps the transparent expression wrappers a
// declaration commonly places around an object literal. None changes which
// direct properties the literal declares.
func objectLiteralInitializer(initializer *shimast.Node) *shimast.ObjectLiteralExpression {
  if object := unwrapExpression(initializer); object != nil && object.Kind == shimast.KindObjectLiteralExpression {
    return object.AsObjectLiteralExpression()
  }
  return nil
}

// objectMemberIdentity returns the source-visible name and details kind of one
// direct object-literal property. The boolean distinguishes an unsupported
// spread or dynamic computed key from the valid static property name `""`.
func objectMemberIdentity(property *shimast.Node) (string, NodeKind, bool) {
  kind := NodeVariable
  switch property.Kind {
  case shimast.KindPropertyAssignment, shimast.KindShorthandPropertyAssignment:
  case shimast.KindMethodDeclaration, shimast.KindGetAccessor, shimast.KindSetAccessor:
    kind = NodeMethod
  default:
    return "", "", false
  }
  name, ok := staticObjectMemberName(property.Name())
  return name, kind, ok
}

// staticObjectMemberName resolves the declaration forms whose property name is
// fixed by syntax. A computed literal is fixed; a computed expression is not.
func staticObjectMemberName(name *shimast.Node) (string, bool) {
  if name == nil {
    return "", false
  }
  if name.Kind == shimast.KindComputedPropertyName {
    name = name.Expression()
    for name.Kind == shimast.KindParenthesizedExpression {
      name = name.Expression()
    }
  } else if name.Kind == shimast.KindIdentifier {
    return name.Text(), true
  }
  switch name.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindNumericLiteral, shimast.KindBigIntLiteral:
    return name.Text(), true
  }
  return "", false
}
