package ast

import (
  "testing"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
)

// TestSymbolTablePreservesBindings verifies table identity across the
// SymbolTable pointer alias (samchon/ttsc#3378).
//
//  1. Initialize a nil slot, insert a symbol and ask for the table again.
//  2. Compare independently created tables and a single named binding.
//  3. Keep different bindings under the same key in a symbol's two tables.
//
// @evidence contracts/testing.md#behavioral-verification Calls the bridge constructors and slot accessors and reads through the compiler's table and symbol methods.
// @evidence contracts/testing.md#independent-expectations The two symbol pointers and the original slot identify the expected entries and storage.
// @evidence contracts/testing.md#distinguishing-cases Checks initial allocation, reuse after a write and isolation between exports and members.
// @evidence contracts/testing.md#execution-ownership This Go unit owns all symbols and the arena in memory.
func TestSymbolTablePreservesBindings(t *testing.T) {
  first, second := innerast.NewSymbol(), innerast.NewSymbol()
  var slot SymbolTable
  table := GetSymbolTable(&slot)
  if table == nil || table != slot {
    t.Fatal("the caller's slot was not initialized")
  }
  table.Set("key", first)
  if got := GetSymbolTable(&slot); got != table || got.Get("key") != first {
    t.Fatal("lookup discarded the populated table")
  }
  plain, reserved := NewSymbolTable(), NewSymbolTableWithCapacity(16)
  plain.Set("key", second)
  if reserved.Get("key") != nil || SymbolTableOf("key", first).Get("key") != first {
    t.Fatal("new tables shared or lost a binding")
  }
  owner := innerast.NewSymbol()
  var arena SymbolExtraArena
  GetMembers(owner, &arena).Set("key", first)
  GetExports(owner, &arena).Set("key", second)
  if owner.Members().Get("key") != first || owner.Exports().Get("key") != second {
    t.Fatal("member and export bindings must stay on their own tables")
  }
}
