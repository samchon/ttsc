package linthost

import (
  "testing"
)

// TestUnicornPreventAbbreviationsKeepsMappedAndConditionalTypeScopesIndependent
// verifies that each `infer` and each mapped type may use the same expanded
// name.
//
// Both declare a type parameter that lives only inside its own type.
//
//  1. Fix `Ctx` in two conditional types and in two mapped types of one
//     tuple.
//  2. Require a plain `Context` in all four in the authored output.
//
// @evidence contracts/testing.md#behavioral-verification The fixer checks authored conditional infer and mapped type variable renames.
// @evidence contracts/testing.md#independent-expectations Separate TypeScript infer/mapped scopes independently permit Context reuse without capture.
// @evidence contracts/testing.md#distinguishing-cases Two conditional and two mapped Ctx variables retain separate Context replacements and references.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreventAbbreviationsKeepsMappedAndConditionalTypeScopesIndependent owns its explicit variants and named subcases where present as a discoverable Go unit entry; Checker-backed rule snapshots and actual disk fix application run in the shared Go process with isolated authored fixture files; no installed consumer, native producer or product child host runs.
func TestUnicornPreventAbbreviationsKeepsMappedAndConditionalTypeScopesIndependent(t *testing.T) {
  source := "type Pair<T, U> = [\n  T extends infer Ctx ? Ctx : never,\n  U extends infer Ctx ? Ctx : never,\n  { [Ctx in keyof T]: T[Ctx] },\n  { [Ctx in keyof U]: U[Ctx] },\n];\n"
  assertFixSnapshot(
    t,
    unicornPreventAbbreviationsRuleName,
    source,
    "type Pair<T, U> = [\n  T extends infer Context ? Context : never,\n  U extends infer Context ? Context : never,\n  { [Context in keyof T]: T[Context] },\n  { [Context in keyof U]: U[Context] },\n];\n",
  )
}
