package linthost

import (
  "testing"
)

// TestUnicornPreventAbbreviationsSeparatesGeneratedNamesAtCrossScopeReads
// verifies that an inner binding gets a suffix when its scope reads the outer
// one.
//
// With one name for both, the read of the outer binding would hit the inner
// one before its declaration.
//
//  1. Fix `errCb` outside and `errorCb` inside, with a read of the outer one
//     in the inner block.
//  2. Require `errorCallback` outside and `errorCallback_` inside in the
//     authored output.
//
// @evidence contracts/testing.md#behavioral-verification The fixer checks authored suffix placement when an inner scope reads the outer binding.
// @evidence contracts/testing.md#independent-expectations Renaming the inner declaration to the same candidate would capture the outer read, independently requiring an inner suffix.
// @evidence contracts/testing.md#distinguishing-cases Outer errCb becomes errorCallback and inner errorCb becomes errorCallback_, preserving the outer read.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreventAbbreviationsSeparatesGeneratedNamesAtCrossScopeReads owns its explicit variants and named subcases where present as a discoverable Go unit entry; Checker-backed rule snapshots and actual disk fix application run in the shared Go process with isolated authored fixture files; no installed consumer, native producer or product child host runs.
func TestUnicornPreventAbbreviationsSeparatesGeneratedNamesAtCrossScopeReads(t *testing.T) {
  source := "const errCb = \"outer\";\n{\n  console.log(errCb);\n  const errorCb = \"inner\";\n  console.log(errorCb);\n}\n"
  assertFixSnapshot(
    t,
    unicornPreventAbbreviationsRuleName,
    source,
    "const errorCallback = \"outer\";\n{\n  console.log(errorCallback);\n  const errorCallback_ = \"inner\";\n  console.log(errorCallback_);\n}\n",
  )
}
