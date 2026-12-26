// gen_shims:hand-maintained

package ast

import innerast "github.com/microsoft/TypeScript/tsc/internal/ast"

// GetLeftmostExpression descends to the leftmost expression, optionally
// stopping at calls.
//
// @evidence contracts/common.md#principled-implementation The compiler owns each descent and its stopping condition.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetLeftmostExpression.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetLeftmostExpression in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetLeftmostExpression(node *Expression, stopAtCallExpressions bool) *Expression {
  return innerast.GetLeftmostExpression(node, stopAtCallExpressions)
}

// GetInitializerOfBinaryExpression reads the final initializer from a binary
// chain whose rightmost node wraps an expression.
//
// @evidence contracts/common.md#principled-implementation The compiler follows the chain of right operands once.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetInitializerOfBinaryExpression.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetInitializerOfBinaryExpression in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetInitializerOfBinaryExpression(expr *BinaryExpression) *Expression {
  return innerast.GetInitializerOfBinaryExpression(expr)
}

// IsOptionalChainRoot reports whether the expression starts an optional
// chain.
//
// @evidence contracts/common.md#principled-implementation The compiler checks the question-dot token on the chain.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.IsOptionalChainRoot.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes IsOptionalChainRoot in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func IsOptionalChainRoot(node *Expression) bool {
  return innerast.IsOptionalChainRoot(node)
}

// IsOutermostOptionalChain reports whether a parent-linked optional chain
// ends at this node.
//
// @evidence contracts/common.md#principled-implementation The parent link distinguishes an outer chain from a nested step.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.IsOutermostOptionalChain.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes IsOutermostOptionalChain in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func IsOutermostOptionalChain(node *Expression) bool {
  return innerast.IsOutermostOptionalChain(node)
}

// IsOuterExpression reports whether the selected wrapper kinds include the
// expression.
//
// @evidence contracts/common.md#principled-implementation The compiler interprets the complete kind mask.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.IsOuterExpression.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes IsOuterExpression in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func IsOuterExpression(node *Expression, kinds OuterExpressionKinds) bool {
  return innerast.IsOuterExpression(node, kinds)
}

// SkipOuterExpressions unwraps successive expressions selected by the
// supplied mask.
//
// @evidence contracts/common.md#principled-implementation The compiler follows only the selected wrappers.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.SkipOuterExpressions.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes SkipOuterExpressions in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func SkipOuterExpressions(node *Expression, kinds OuterExpressionKinds) *Expression {
  return innerast.SkipOuterExpressions(node, kinds)
}

// SkipParentheses descends through parentheses to the enclosed expression.
//
// @evidence contracts/common.md#principled-implementation The compiler stops at the first other expression kind.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.SkipParentheses.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes SkipParentheses in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func SkipParentheses(node *Expression) *Expression {
  return innerast.SkipParentheses(node)
}

// SkipPartiallyEmittedExpressions descends through partially emitted
// wrappers.
//
// @evidence contracts/common.md#principled-implementation Only the compiler's partially emitted wrappers are skipped.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.SkipPartiallyEmittedExpressions.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes SkipPartiallyEmittedExpressions in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func SkipPartiallyEmittedExpressions(node *Expression) *Expression {
  return innerast.SkipPartiallyEmittedExpressions(node)
}

// WalkUpParenthesizedExpressions follows parent links while the current node
// is a parenthesized expression.
//
// @evidence contracts/common.md#principled-implementation The compiler stops at the first other node or nil.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.WalkUpParenthesizedExpressions.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes WalkUpParenthesizedExpressions in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func WalkUpParenthesizedExpressions(node *Expression) *Node {
  return innerast.WalkUpParenthesizedExpressions(node)
}

// WalkUpParenthesizedTypes follows parent links while the current node is a
// parenthesized type.
//
// @evidence contracts/common.md#principled-implementation The compiler stops at the first other node or nil.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.WalkUpParenthesizedTypes.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes WalkUpParenthesizedTypes in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func WalkUpParenthesizedTypes(node *TypeNode) *Node {
  return innerast.WalkUpParenthesizedTypes(node)
}

// NewFlowReduceLabelData creates a flow reduction node referencing the
// supplied target and antecedents.
//
// @evidence contracts/common.md#principled-implementation The compiler stores the original flow references.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.NewFlowReduceLabelData.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes NewFlowReduceLabelData in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func NewFlowReduceLabelData(target *FlowLabel, antecedents *FlowList) *Node {
  return innerast.NewFlowReduceLabelData(target, antecedents)
}

// GetDeclarationFromName returns the declaration owning a name or nil if none
// matches.
//
// @evidence contracts/common.md#principled-implementation The compiler tests the parent and name position.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetDeclarationFromName.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetDeclarationFromName in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetDeclarationFromName(name *Node) *Declaration {
  return innerast.GetDeclarationFromName(name)
}

// GetTypeAnnotationNode returns the type annotation selected by the node
// kind, if present.
//
// @evidence contracts/common.md#principled-implementation The compiler selects the annotation from the existing syntax.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetTypeAnnotationNode.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetTypeAnnotationNode in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetTypeAnnotationNode(node *Node) *TypeNode {
  return innerast.GetTypeAnnotationNode(node)
}

// GetTypeNodePrecedence returns the compiler's precedence for a type node.
//
// @evidence contracts/common.md#principled-implementation The syntax kind determines precedence.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetTypeNodePrecedence.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetTypeNodePrecedence in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetTypeNodePrecedence(n *TypeNode) TypePrecedence {
  return innerast.GetTypeNodePrecedence(n)
}

// GetRestParameterElementType returns an array element or first type argument
// from a rest parameter type, if present.
//
// @evidence contracts/common.md#principled-implementation The compiler inspects the type node and accepts nil.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetRestParameterElementType.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetRestParameterElementType in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetRestParameterElementType(node *ParameterDeclarationNode) *Node {
  return innerast.GetRestParameterElementType(node)
}

// GetSemanticJsxChildren filters empty JSX expressions and whitespace-only
// JSX text from the children.
//
// @evidence contracts/common.md#principled-implementation The compiler filters the supplied slice once.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetSemanticJsxChildren.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetSemanticJsxChildren in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetSemanticJsxChildren(children []*JsxChild) []*JsxChild {
  return innerast.GetSemanticJsxChildren(children)
}

// TagNamesAreEquivalent compares two JSX tag names using their syntax and
// text.
//
// @evidence contracts/common.md#principled-implementation The compiler handles qualified and namespaced tags.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.TagNamesAreEquivalent.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes TagNamesAreEquivalent in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func TagNamesAreEquivalent(lhs *Expression, rhs *Expression) bool {
  return innerast.TagNamesAreEquivalent(lhs, rhs)
}
