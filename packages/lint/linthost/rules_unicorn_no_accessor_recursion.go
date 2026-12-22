// unicorn/no-accessor-recursion: a `get value()` that reads
// `this.value` triggers itself — the getter is the only thing that
// resolves `this.value`, so the call recurses until the stack runs
// out. The same holds for a setter that writes the property. A getter
// that only writes `this.value` and a setter that only reads it run the
// other accessor and are left alone.
//
// AST-only: visit both `KindGetAccessor` and `KindSetAccessor`. Take
// the accessor's own name and walk its body for every `this.<name>`,
// `this["<name>"]` and, in a getter, `const { <name> } = this`. The walk
// passes through arrow functions, which keep the outer `this`, and stops
// at everything that binds its own: other functions, accessors, field
// initializers and static blocks.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-accessor-recursion.md
package linthost

import (
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornNoAccessorRecursion struct{}

func (unicornNoAccessorRecursion) Name() string { return "unicorn/no-accessor-recursion" }
func (unicornNoAccessorRecursion) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindGetAccessor, shimast.KindSetAccessor}
}
func (unicornNoAccessorRecursion) Check(ctx *Context, node *shimast.Node) {
  key := node.Name()
  private := key.Kind == shimast.KindPrivateIdentifier
  name := staticPropertyKey(nil, key)
  if private {
    name = shimast.NodeText(key)
  }
  if name == "" || node.Body() == nil {
    return
  }
  getter := node.Kind == shimast.KindGetAccessor
  verb := "Writing"
  if getter {
    verb = "Reading"
  }
  walkWithinThis(node.Body(), func(child *shimast.Node) {
    if getter && !private && child.Kind == shimast.KindBindingElement {
      if unicornBindingReadsThis(child, name) {
        ctx.Report(child, fmt.Sprintf("Reading `this.%s` inside the `%s` accessor recurses forever.", name, name))
      }
      return
    }
    member, ok := referenceMemberParts(child)
    if !ok || member.staticKey == nil || *member.staticKey != name || member.private != private ||
      unwrapReferenceExpression(member.object).Kind != shimast.KindThisKeyword {
      return
    }
    reads, writes := referenceAccess(child)
    if getter && reads || !getter && writes {
      ctx.Report(child, fmt.Sprintf("%s `this.%s` inside the `%s` accessor recurses forever.", verb, name, name))
    }
  })
}

// referenceAccess reports whether the expression around a member reads it, and
// whether it writes it. `a.b += 1` and `a.b++` do both, and `delete a.b` neither.
func referenceAccess(node *shimast.Node) (reads, writes bool) {
  child, parent := outsideWrappers(node)
  switch parent.Kind {
  case shimast.KindDeleteExpression:
    return false, false
  case shimast.KindPrefixUnaryExpression:
    switch parent.AsPrefixUnaryExpression().Operator {
    case shimast.KindPlusPlusToken, shimast.KindMinusMinusToken:
      return true, true
    }
  case shimast.KindPostfixUnaryExpression:
    return true, true
  case shimast.KindBinaryExpression:
    expression := parent.AsBinaryExpression()
    if operator := expression.OperatorToken.Kind; expression.Left == child &&
      operator != shimast.KindEqualsToken && isAssignmentOperator(operator) {
      return true, true
    }
  }
  written := isDestructuringAssignmentTarget(node)
  return !written, written
}

// unicornBindingReadsThis reports whether element takes the property name out of
// `this`: `const { name } = this`.
func unicornBindingReadsThis(element *shimast.Node, name string) bool {
  binding := element.AsBindingElement()
  key := binding.PropertyName
  if key == nil {
    key = binding.Name()
  }
  pattern := element.Parent
  if binding.DotDotDotToken != nil || pattern.Kind != shimast.KindObjectBindingPattern ||
    pattern.Parent.Kind != shimast.KindVariableDeclaration || staticPropertyKey(nil, key) != name {
    return false
  }
  source := unwrapReferenceExpression(pattern.Parent.AsVariableDeclaration().Initializer)
  return source != nil && source.Kind == shimast.KindThisKeyword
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

func init() {
  Register(unicornNoAccessorRecursion{})
}
