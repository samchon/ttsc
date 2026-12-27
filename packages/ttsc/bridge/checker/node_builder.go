// gen_shims:hand-maintained

package checker

import (
  "github.com/microsoft/TypeScript/tsc/internal/ast"
  innerchecker "github.com/microsoft/TypeScript/tsc/internal/checker"
  "github.com/microsoft/TypeScript/tsc/internal/printer"
)

// NewNodeBuilderEx creates a builder with the caller's identifier map. Keep
// the checker locked and the emit context live while using it.
//
// @evidence contracts/common.md#principled-implementation The builder receives the original checker, context and map.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerchecker.NewNodeBuilderEx.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes NewNodeBuilderEx in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func NewNodeBuilderEx(ch *Checker, e *printer.EmitContext, idToSymbol map[*ast.IdentifierNode]*ast.Symbol) *NodeBuilder {
  return innerchecker.NewNodeBuilderEx(ch, e, idToSymbol)
}
