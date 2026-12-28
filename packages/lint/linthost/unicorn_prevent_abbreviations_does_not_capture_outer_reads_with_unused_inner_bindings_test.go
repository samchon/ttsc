package linthost

import (
  "testing"
)

// TestUnicornPreventAbbreviationsDoesNotCaptureOuterReadsWithUnusedInnerBindings
// verifies that an unused inner binding still gives way to an outer one that
// is read inside its scope.
//
// The inner binding has no reads of its own, but under the same name it would
// capture the read of the outer one.
//
//  1. Fix `cur` outside and an unused `curr` inside, with a read of `cur` in
//     the innermost block.
//  2. Require `current` outside and `current_` inside in the authored output.
//
// @evidence contracts/testing.md#behavioral-verification Actual fix execution compares nested cur/curr bindings with the authored output.
// @evidence contracts/testing.md#independent-expectations An inner generated candidate can capture an outer read even when the inner binding has no own use; that independent lexical relation requires a suffix.
// @evidence contracts/testing.md#distinguishing-cases Outer cur becomes current and unused inner curr becomes current_, leaving the deepest read bound outside.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreventAbbreviationsDoesNotCaptureOuterReadsWithUnusedInnerBindings owns its explicit variants and named subcases where present as a discoverable Go unit entry; Checker-backed rule snapshots and actual disk fix application run in the shared Go process with isolated authored fixture files; no installed consumer, native producer or product child host runs.
func TestUnicornPreventAbbreviationsDoesNotCaptureOuterReadsWithUnusedInnerBindings(t *testing.T) {
  source := "const cur = 1;\n{\n  const curr = 2;\n  {\n    console.log(cur);\n  }\n}\n"
  assertFixSnapshot(
    t,
    unicornPreventAbbreviationsRuleName,
    source,
    "const current = 1;\n{\n  const current_ = 2;\n  {\n    console.log(current);\n  }\n}\n",
  )
}
