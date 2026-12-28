package linthost

import (
  "testing"
)

// TestUnicornPreventAbbreviationsPreservesCanonicalUpperFirstForUncasedPrefixes
// verifies that a name which begins with a sign without case gets a
// replacement in upper case.
//
// JavaScript finds `$` equal to its own upper case, so upstream takes such a
// name for a capitalized one.
//
//  1. Fix `$err` with `failure` as its replacement.
//  2. Require `Failure` in the authored output.
//
// @evidence contracts/testing.md#behavioral-verification Actual fix execution checks the authored Failure replacement for the $err binding.
// @evidence contracts/testing.md#independent-expectations The supported upstream upper-first compatibility policy independently determines the literal replacement for this uncased-prefix name.
// @evidence contracts/testing.md#distinguishing-cases The $err declaration/use become Failure consistently, retaining the prefix-casing boundary.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreventAbbreviationsPreservesCanonicalUpperFirstForUncasedPrefixes owns its explicit variants and named subcases where present as a discoverable Go unit entry; Checker-backed rule snapshots and actual disk fix application run in the shared Go process with isolated authored fixture files; no installed consumer, native producer or product child host runs.
func TestUnicornPreventAbbreviationsPreservesCanonicalUpperFirstForUncasedPrefixes(t *testing.T) {
  assertFixSnapshotWithOptions(
    t,
    unicornPreventAbbreviationsRuleName,
    "const $err = new Error();\nvoid $err;\n",
    `{"extendDefaultReplacements":false,"replacements":{"$err":{"failure":true}}}`,
    "const Failure = new Error();\nvoid Failure;\n",
  )
}
