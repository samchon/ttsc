package linthost

import (
  "testing"
)

// TestUnicornPreventAbbreviationsUsesFunctionScopeForDestructuredVarCollisions
// verifies that destructured `var` bindings of separate blocks get different
// names.
//
// A `var` belongs to the whole function. One name for both would join two
// variables into one.
//
//  1. Fix `var { first: idx }` and `var { second: i }` in two blocks of a
//     function.
//  2. Require `index` and `index_` in the authored output.
//
// @evidence contracts/testing.md#behavioral-verification Actual fix execution compares two destructured var renames with authored full source.
// @evidence contracts/testing.md#independent-expectations Destructured var declarations share function scope, independently requiring index and index_ rather than duplicate names.
// @evidence contracts/testing.md#distinguishing-cases Property keys first/second remain intact while idx/i bindings and their reads receive distinct candidates.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreventAbbreviationsUsesFunctionScopeForDestructuredVarCollisions owns its explicit variants and named subcases where present as a discoverable Go unit entry; Checker-backed rule snapshots and actual disk fix application run in the shared Go process with isolated authored fixture files; no installed consumer, native producer or product child host runs.
func TestUnicornPreventAbbreviationsUsesFunctionScopeForDestructuredVarCollisions(t *testing.T) {
  source := "function read(source: Record<string, number>): void {\n  if (source.first) {\n    var { first: idx } = source;\n    console.log(idx);\n  }\n  if (source.second) {\n    var { second: i } = source;\n    console.log(i);\n  }\n}\nvoid read;\n"
  assertFixSnapshot(
    t,
    unicornPreventAbbreviationsRuleName,
    source,
    "function read(source: Record<string, number>): void {\n  if (source.first) {\n    var { first: index } = source;\n    console.log(index);\n  }\n  if (source.second) {\n    var { second: index_ } = source;\n    console.log(index_);\n  }\n}\nvoid read;\n",
  )
}
