// gen_shims:hand-maintained

package ast

import innerast "github.com/microsoft/TypeScript/tsc/internal/ast"

// NewSymbolTable creates an empty compiler symbol table.
//
// @evidence contracts/common.md#principled-implementation Each call needs independent mutable storage.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the request to innerast.NewSymbolTable.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes NewSymbolTable in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func NewSymbolTable() SymbolTable {
  return innerast.NewSymbolTable()
}

// NewSymbolTableWithCapacity creates an empty symbol table with room for the
// requested number of entries.
//
// @evidence contracts/common.md#principled-implementation The compiler chooses storage from the capacity hint.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.NewSymbolTableWithCapacity.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes NewSymbolTableWithCapacity in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func NewSymbolTableWithCapacity(capacity int) SymbolTable {
  return innerast.NewSymbolTableWithCapacity(capacity)
}

// SymbolTableOf creates a table with one binding to the supplied symbol.
//
// @evidence contracts/common.md#principled-implementation The original symbol is inserted without cloning.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.SymbolTableOf.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes SymbolTableOf in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func SymbolTableOf(name string, symbol *Symbol) SymbolTable {
  return innerast.SymbolTableOf(name, symbol)
}

// GetSymbolTable initializes an empty table slot and returns the table held
// there.
//
// @evidence contracts/common.md#principled-implementation The caller's slot preserves the first allocation.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetSymbolTable.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetSymbolTable in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetSymbolTable(data *SymbolTable) SymbolTable {
  return innerast.GetSymbolTable(data)
}

// GetMembers returns the symbol's member table. Supply the arena that owns
// any new symbol metadata.
//
// @evidence contracts/common.md#principled-implementation The symbol owns the table across calls.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetMembers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetMembers in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetMembers(symbol *Symbol, arena *SymbolExtraArena) SymbolTable {
  return innerast.GetMembers(symbol, arena)
}

// GetExports returns the symbol's export table. Supply the arena that owns
// any new symbol metadata.
//
// @evidence contracts/common.md#principled-implementation The compiler reuses the symbol's export slot.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetExports.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetExports in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetExports(symbol *Symbol, arena *SymbolExtraArena) SymbolTable {
  return innerast.GetExports(symbol, arena)
}

// GetLocals gets or creates the locals table of a node that supports locals.
//
// @evidence contracts/common.md#principled-implementation The container holds the table across calls.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetLocals.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetLocals in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetLocals(container *Node) SymbolTable {
  return innerast.GetLocals(container)
}
