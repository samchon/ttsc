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
func (g *Graph) collectObjectMembers(path string, declaration *shimast.Node) {
  object := objectLiteralInitializer(declaration.Initializer())
  if object == nil || declaration.Symbol() == nil {
    return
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
    collectObjectDeclaration(g, path, property)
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

// objectMemberSignatureSpan finds the earliest AST boundary after which source
// belongs to a value body rather than the member outline. It keeps compact
// scalar initializers such as `real: 1`, but stops before function bodies,
// arrow expressions, nested object members, and array contents can be copied
// onto the wire.
func objectMemberSignatureSpan(property *shimast.Node) (end int, boundary bool, tokenLen int) {
  end = property.End()
  candidate, found := sourceBodyBoundary(property)
  if !found || candidate.end <= property.Pos() || candidate.end > end {
    return end, false, 0
  }
  return candidate.end, true, candidate.tokenLen
}

type signatureBoundary struct {
  end      int
  tokenLen int
}

func sourceBodyBoundary(node *shimast.Node) (signatureBoundary, bool) {
  switch node.Kind {
  case shimast.KindArrowFunction:
    return signatureBoundary{end: node.AsArrowFunction().EqualsGreaterThanToken.End()}, true
  case shimast.KindBlock, shimast.KindObjectLiteralExpression, shimast.KindArrayLiteralExpression:
    return signatureBoundary{end: node.Pos(), tokenLen: 1}, true
  case shimast.KindClassExpression:
    return signatureBoundary{end: node.Pos(), tokenLen: len("class")}, true
  }

  var boundary signatureBoundary
  found := false
  node.ForEachChild(func(child *shimast.Node) bool {
    candidate, ok := sourceBodyBoundary(child)
    if ok {
      boundary = candidate
      found = true
      // ForEachChild visits source order, so the first body boundary is the
      // earliest and later children cannot improve the outline cut.
      return true
    }
    return false
  })
  return boundary, found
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
