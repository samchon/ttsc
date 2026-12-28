package linthost

import (
  "testing"
)

// TestUnicornPreventAbbreviationsKeepsShadowedBindingsIndependentAndAvoidsCollisions
// verifies that a name already taken in one scope adds a suffix in that scope
// only.
//
// The collision belongs to the function that declares `error`. The function
// beside it has no such binding.
//
//  1. Fix the parameter `err` of a function that declares `error` and of one
//     that does not.
//  2. Require `error_` in the first and `error` in the second in the authored
//     output.
//
// @evidence contracts/testing.md#behavioral-verification The fixer compares separate lexical bindings with an authored whole-source output.
// @evidence contracts/testing.md#independent-expectations An existing error binding independently requires error_ only in its scope; the sibling scope can use error.
// @evidence contracts/testing.md#distinguishing-cases The outer collision and clean sibling rename retain distinct suffix decisions.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreventAbbreviationsKeepsShadowedBindingsIndependentAndAvoidsCollisions owns its explicit variants and named subcases where present as a discoverable Go unit entry; Checker-backed rule snapshots and actual disk fix application run in the shared Go process with isolated authored fixture files; no installed consumer, native producer or product child host runs.
func TestUnicornPreventAbbreviationsKeepsShadowedBindingsIndependentAndAvoidsCollisions(t *testing.T) {
  source := "function outer(err: string) {\n  const error = \"kept\";\n  return err + error;\n}\nfunction sibling(err: string) {\n  return err;\n}\nvoid [outer, sibling];\n"
  assertFixSnapshot(
    t,
    unicornPreventAbbreviationsRuleName,
    source,
    "function outer(error_: string) {\n  const error = \"kept\";\n  return error_ + error;\n}\nfunction sibling(error: string) {\n  return error;\n}\nvoid [outer, sibling];\n",
  )
}
