// gen_shims:hand-maintained

package printer

import (
  "github.com/microsoft/TypeScript/tsc/internal/ast"
  innerprinter "github.com/microsoft/TypeScript/tsc/internal/printer"
)

// CreateEntityNameFromExpression builds an entity name from an identifier or
// a property chain with identifier names.
//
// @evidence contracts/common.md#principled-implementation The compiler clones and qualifies names with the caller's factory.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerprinter.CreateEntityNameFromExpression.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes CreateEntityNameFromExpression in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func CreateEntityNameFromExpression(f *ast.NodeFactory, node *ast.Expression) *ast.EntityName {
  return innerprinter.CreateEntityNameFromExpression(f, node)
}
