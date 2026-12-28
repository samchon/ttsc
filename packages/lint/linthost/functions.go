// What a node says about functions: which kinds are one, their modifiers, the
// function around a node, and walks that stay inside one body.
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// functionLikeKinds are the kinds isFunctionLikeKind accepts.
var functionLikeKinds = []shimast.Kind{
  shimast.KindFunctionDeclaration,
  shimast.KindFunctionExpression,
  shimast.KindArrowFunction,
  shimast.KindMethodDeclaration,
  shimast.KindGetAccessor,
  shimast.KindSetAccessor,
  shimast.KindConstructor,
}

// isFunctionLikeKind reports whether n is a function or a member with a body: a
// declaration, an expression, an arrow, a method, an accessor or a constructor.
// Each starts a scope of its own.
func isFunctionLikeKind(n *shimast.Node) bool {
  if n == nil {
    return false
  }
  switch n.Kind {
  case
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindMethodDeclaration,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
    shimast.KindConstructor:
    return true
  }
  return false
}

// isPlainFunction reports whether node is a function declaration, a function
// expression or an arrow function. A method, an accessor and a constructor are
// members of what they stand in.
func isPlainFunction(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindFunctionDeclaration, shimast.KindFunctionExpression, shimast.KindArrowFunction:
    return true
  }
  return false
}

// isFunctionExpression reports whether node is a function that stands as a value:
// an arrow function or a `function` expression.
func isFunctionExpression(node *shimast.Node) bool {
  return node != nil && (node.Kind == shimast.KindArrowFunction || node.Kind == shimast.KindFunctionExpression)
}

// isGeneratorFunction reports whether node is a `function*`, a `*method`, or the
// function-expression form thereof.
func isGeneratorFunction(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindFunctionDeclaration:
    return node.AsFunctionDeclaration().AsteriskToken != nil
  case shimast.KindFunctionExpression:
    return node.AsFunctionExpression().AsteriskToken != nil
  case shimast.KindMethodDeclaration:
    return node.AsMethodDeclaration().AsteriskToken != nil
  }
  return false
}

// isAsyncFunction reports whether node is a plain function that is `async`.
func isAsyncFunction(node *shimast.Node) bool {
  return isPlainFunction(node) && hasAsyncModifier(node)
}

// hasAsyncModifier reports whether a function or a method carries the keyword
// `async`.
func hasAsyncModifier(node *shimast.Node) bool {
  return hasModifier(node, shimast.KindAsyncKeyword)
}

// hasModifier reports whether the modifiers of a node hold a token of kind.
func hasModifier(node *shimast.Node, kind shimast.Kind) bool {
  mods := node.Modifiers()
  return mods != nil && slices.ContainsFunc(mods.Nodes, func(modifier *shimast.Node) bool {
    return modifier.Kind == kind
  })
}

// nearestFunction returns the function or member with a body around node, or nil
// outside of any.
func nearestFunction(node *shimast.Node) *shimast.Node {
  for cur := node.Parent; cur != nil; cur = cur.Parent {
    if isFunctionLikeKind(cur) {
      return cur
    }
  }
  return nil
}

// thisOwner returns the function, class member or static block that decides what
// `this` means at node, or nil at the top of the file. An arrow function takes
// the `this` around it.
func thisOwner(node *shimast.Node) *shimast.Node {
  for child, cur := node, node.Parent; cur != nil; child, cur = cur, cur.Parent {
    if child.Kind == shimast.KindComputedPropertyName || child.Kind == shimast.KindDecorator {
      // These run before their member exists, with the `this` around it.
      if cur.Kind == shimast.KindParameter && cur.Parent != nil {
        cur = cur.Parent
      }
      continue
    }
    switch cur.Kind {
    case shimast.KindFunctionDeclaration,
      shimast.KindFunctionExpression,
      shimast.KindMethodDeclaration,
      shimast.KindGetAccessor,
      shimast.KindSetAccessor,
      shimast.KindConstructor,
      shimast.KindClassStaticBlockDeclaration,
      // A field initializer runs with `this` bound to the instance, or to
      // the class for a static field.
      shimast.KindPropertyDeclaration:
      return cur
    }
  }
  return nil
}

// anyOfFunctionBody reports whether matches accepts body or a node inside that
// no nested function owns. It stops at the first one. The body of an arrow can
// be such a function itself.
func anyOfFunctionBody(body *shimast.Node, matches func(*shimast.Node) bool) bool {
  var visit func(*shimast.Node) bool
  visit = func(n *shimast.Node) bool {
    return !isFunctionLikeKind(n) && (matches(n) || n.ForEachChild(visit))
  }
  return visit(body)
}

// walkFunctionBody visits root and every node inside that no nested function
// owns. Unlike with anyOfFunctionBody, root can be a function itself.
func walkFunctionBody(root *shimast.Node, visit func(*shimast.Node)) {
  var walk func(*shimast.Node)
  walk = func(node *shimast.Node) {
    if node != root && isFunctionLikeKind(node) {
      return
    }
    visit(node)
    node.ForEachChild(func(child *shimast.Node) bool {
      walk(child)
      return false
    })
  }
  walk(root)
}

// forEachReturn visits every `return` statement inside root that no nested
// function owns.
func forEachReturn(root *shimast.Node, visit func(*shimast.Node)) {
  walkFunctionBody(root, func(node *shimast.Node) {
    if node.Kind == shimast.KindReturnStatement {
      visit(node)
    }
  })
}

// walkWithinThis visits node and its descendants for which `this` means what it
// means at node.
func walkWithinThis(node *shimast.Node, visit func(*shimast.Node)) {
  visit(node)
  node.ForEachChild(func(child *shimast.Node) bool {
    switch child.Kind {
    case shimast.KindClassStaticBlockDeclaration:
      return false
    case shimast.KindPropertyDeclaration:
      // The computed name of a field runs outside the instance.
      if child.Name().Kind == shimast.KindComputedPropertyName {
        walkWithinThis(child.Name(), visit)
      }
      return false
    }
    if child.Kind == shimast.KindArrowFunction || !isFunctionLikeKind(child) {
      walkWithinThis(child, visit)
    }
    return false
  })
}
