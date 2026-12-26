// gen_shims:hand-maintained

package ast

import innerast "github.com/microsoft/TypeScript/tsc/internal/ast"

// GetHeritageElements returns the elements of the selected heritage clause or
// nil if absent.
//
// @evidence contracts/common.md#principled-implementation The compiler returns its own clause slice.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetHeritageElements.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetHeritageElements in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetHeritageElements(node *Node, kind Kind) []*Node {
  return innerast.GetHeritageElements(node, kind)
}

// GetExtendsHeritageClauseElements returns the extends elements of a class or
// interface, or nil if absent.
//
// @evidence contracts/common.md#principled-implementation The compiler selects the extends clause once.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetExtendsHeritageClauseElements.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetExtendsHeritageClauseElements in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetExtendsHeritageClauseElements(node *Node) []*Node {
  return innerast.GetExtendsHeritageClauseElements(node)
}

// GetImplementsHeritageClauseElements returns the implements elements of a
// class or nil if absent.
//
// @evidence contracts/common.md#principled-implementation The compiler selects the implements clause once.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetImplementsHeritageClauseElements.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetImplementsHeritageClauseElements in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetImplementsHeritageClauseElements(node *Node) []*Node {
  return innerast.GetImplementsHeritageClauseElements(node)
}

// GetHeritageClauseElementName returns the type name or expression of a
// heritage element.
//
// @evidence contracts/common.md#principled-implementation The compiler selects the child according to the syntax kind.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetHeritageClauseElementName.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetHeritageClauseElementName in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetHeritageClauseElementName(node *Node) *Node {
  return innerast.GetHeritageClauseElementName(node)
}

// GetClassExtendsHeritageElement returns the first base class expression or
// nil if absent.
//
// @evidence contracts/common.md#principled-implementation The first extends element comes from the existing tree.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetClassExtendsHeritageElement.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetClassExtendsHeritageElement in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetClassExtendsHeritageElement(node *Node) *ExpressionWithTypeArgumentsNode {
  return innerast.GetClassExtendsHeritageElement(node)
}

// TryGetClassExtendingExpressionWithTypeArguments returns the enclosing class
// for an extends expression with type arguments.
//
// @evidence contracts/common.md#principled-implementation The compiler checks the parent clause and rejects implements clauses.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.TryGetClassExtendingExpressionWithTypeArguments.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes TryGetClassExtendingExpressionWithTypeArguments in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func TryGetClassExtendingExpressionWithTypeArguments(node *Node) *ClassLikeDeclaration {
  return innerast.TryGetClassExtendingExpressionWithTypeArguments(node)
}

// TryGetClassImplementingOrExtendingHeritageClauseElement returns the
// enclosing class and whether the element belongs to an implements clause.
//
// @evidence contracts/common.md#principled-implementation The class and clause flag come from the same parent chain.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.TryGetClassImplementingOrExtendingHeritageClauseElement.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes TryGetClassImplementingOrExtendingHeritageClauseElement in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func TryGetClassImplementingOrExtendingHeritageClauseElement(node *Node) (*ClassLikeDeclaration, bool) {
  return innerast.TryGetClassImplementingOrExtendingHeritageClauseElement(node)
}

// FindConstructorDeclaration returns the class constructor with a body or nil
// if none exists.
//
// @evidence contracts/common.md#principled-implementation The compiler inspects members until it finds an implementation.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.FindConstructorDeclaration.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes FindConstructorDeclaration in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func FindConstructorDeclaration(node *ClassLikeDeclaration) *Node {
  return innerast.FindConstructorDeclaration(node)
}

// IsInitializedProperty reports whether a class member is a property with an
// initializer.
//
// @evidence contracts/common.md#principled-implementation The compiler tests the member kind and initializer together.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.IsInitializedProperty.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes IsInitializedProperty in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func IsInitializedProperty(member *ClassElement) bool {
  return innerast.IsInitializedProperty(member)
}

// GetAllAccessorDeclarations pairs an accessor with its counterpart among
// sibling declarations when their names permit it.
//
// @evidence contracts/common.md#principled-implementation The compiler handles dynamic names and matching accessors.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetAllAccessorDeclarations.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetAllAccessorDeclarations in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetAllAccessorDeclarations(parentDeclarations []*Node, accessor *AccessorDeclaration) AllAccessorDeclarations {
  return innerast.GetAllAccessorDeclarations(parentDeclarations, accessor)
}

// GetAllAccessorDeclarationsForDeclaration locates matching accessors among a
// symbol's declarations.
//
// @evidence contracts/common.md#principled-implementation The compiler uses the supplied symbol grouping.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetAllAccessorDeclarationsForDeclaration.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetAllAccessorDeclarationsForDeclaration in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetAllAccessorDeclarationsForDeclaration(accessor *AccessorDeclaration, declarationsOfSymbol []*Node) AllAccessorDeclarations {
  return innerast.GetAllAccessorDeclarationsForDeclaration(accessor, declarationsOfSymbol)
}
