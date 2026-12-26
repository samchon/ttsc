// gen_shims:hand-maintained

package transformers

import (
  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/printer"
  innertransformers "github.com/microsoft/TypeScript/tsc/internal/transformers"
)

// IsHelperName reports whether the emit context marks an identifier as a
// helper.
//
// @evidence contracts/common.md#principled-implementation The compiler reads the helper flag from this context.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innertransformers.IsHelperName.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes IsHelperName in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func IsHelperName(emitContext *printer.EmitContext, name *ast.IdentifierNode) bool {
  return innertransformers.IsHelperName(emitContext, name)
}

// IsLocalName reports whether the emit context marks an identifier as local.
//
// @evidence contracts/common.md#principled-implementation The compiler reads the local flag from this context.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innertransformers.IsLocalName.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes IsLocalName in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func IsLocalName(emitContext *printer.EmitContext, name *ast.IdentifierNode) bool {
  return innertransformers.IsLocalName(emitContext, name)
}

// IsExportName reports whether the emit context marks an identifier as an
// export.
//
// @evidence contracts/common.md#principled-implementation The compiler reads the export flag from this context.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innertransformers.IsExportName.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes IsExportName in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func IsExportName(emitContext *printer.EmitContext, name *ast.IdentifierNode) bool {
  return innertransformers.IsExportName(emitContext, name)
}

// IsIdentifierReference reports whether an identifier acts as a reference in
// its parent.
//
// @evidence contracts/common.md#principled-implementation The compiler checks the identifier's position in that parent.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innertransformers.IsIdentifierReference.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes IsIdentifierReference in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func IsIdentifierReference(name *ast.IdentifierNode, parent *ast.Node) bool {
  return innertransformers.IsIdentifierReference(name, parent)
}

// ConvertBindingPatternToAssignmentPattern converts an array or object
// binding pattern into an assignment target.
//
// @evidence contracts/common.md#principled-implementation The compiler builds the assignment pattern in the supplied emit context.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innertransformers.ConvertBindingPatternToAssignmentPattern.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes ConvertBindingPatternToAssignmentPattern in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func ConvertBindingPatternToAssignmentPattern(emitContext *printer.EmitContext, element *ast.BindingPattern) *ast.Expression {
  return innertransformers.ConvertBindingPatternToAssignmentPattern(emitContext, element)
}

// ConvertVariableDeclarationToAssignmentExpression builds an assignment from
// an initialized variable declaration or returns nil without an initializer.
//
// @evidence contracts/common.md#principled-implementation The compiler records the original declaration in the emit context.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innertransformers.ConvertVariableDeclarationToAssignmentExpression.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes ConvertVariableDeclarationToAssignmentExpression in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func ConvertVariableDeclarationToAssignmentExpression(emitContext *printer.EmitContext, element *ast.VariableDeclaration) *ast.Expression {
  return innertransformers.ConvertVariableDeclarationToAssignmentExpression(emitContext, element)
}

// IsSimpleCopiableExpression reports whether the compiler considers an
// expression simple enough to copy.
//
// @evidence contracts/common.md#principled-implementation The compiler classifies the expression by kind.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innertransformers.IsSimpleCopiableExpression.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes IsSimpleCopiableExpression in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func IsSimpleCopiableExpression(expression *ast.Expression) bool {
  return innertransformers.IsSimpleCopiableExpression(expression)
}

// IsSimpleInlineableExpression reports whether a simple expression can be
// inlined, excluding identifiers.
//
// @evidence contracts/common.md#principled-implementation The compiler applies the additional identifier exclusion.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innertransformers.IsSimpleInlineableExpression.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes IsSimpleInlineableExpression in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func IsSimpleInlineableExpression(expression *ast.Expression) bool {
  return innertransformers.IsSimpleInlineableExpression(expression)
}

// FindSuperStatementIndexPath returns the indices leading to a super call
// starting at the supplied statement index.
//
// @evidence contracts/common.md#principled-implementation The compiler performs one search and orders the indices from the outside in.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innertransformers.FindSuperStatementIndexPath.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes FindSuperStatementIndexPath in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func FindSuperStatementIndexPath(statements []*ast.Statement, start int) []int {
  return innertransformers.FindSuperStatementIndexPath(statements, start)
}

// GetSuperCallFromStatement returns the super call of an expression statement
// or nil when it has none.
//
// @evidence contracts/common.md#principled-implementation The compiler skips parentheses before checking for the call.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innertransformers.GetSuperCallFromStatement.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetSuperCallFromStatement in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetSuperCallFromStatement(statement *ast.Statement) *ast.Node {
  return innertransformers.GetSuperCallFromStatement(statement)
}
