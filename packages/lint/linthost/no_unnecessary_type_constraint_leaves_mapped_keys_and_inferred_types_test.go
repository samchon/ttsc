package linthost

import "testing"

// TestNoUnnecessaryTypeConstraintLeavesMappedKeysAndInferredTypes verifies that
// `typescript/no-unnecessary-type-constraint` judges type parameter lists only.
//
// The parser also makes a type parameter of the key of a mapped type and of an
// `infer` type. `any` in `{ [K in any]: X }` is the set of keys, and deleting it
// leaves `{ [K]: X }`, which does not parse. `extends unknown` behind `infer U`
// keeps the constraint of the surrounding type parameter from `U`.
//
//  1. Assert a mapped type over `any` has no finding.
//  2. Assert an inferred type constrained to `unknown` has none either.
//  3. Assert the fix of a type alias beside both changes the alias alone.
//
// @evidence contracts/testing.md#behavioral-verification The rule stays silent on a mapped key and on an inferred type, and still repairs a declared type parameter in the same file.
// @evidence contracts/testing.md#independent-expectations typescript-eslint selects type parameters of a declaration list only, and the authored output keeps both other types byte for byte.
// @evidence contracts/testing.md#distinguishing-cases The two parsed type parameters outside a list stand apart from the declared one that shares their constraint keywords.
// @evidence contracts/testing.md#execution-ownership TestNoUnnecessaryTypeConstraintLeavesMappedKeysAndInferredTypes runs assertRuleSkipsSource and assertFixSnapshot in process on sources held in memory.
func TestNoUnnecessaryTypeConstraintLeavesMappedKeysAndInferredTypes(t *testing.T) {
  const rule = "typescript/no-unnecessary-type-constraint"
  const mapped = "export type Dictionary = { [K in any]: string };\n"
  const inferred = "export type Content<T> = T extends Set<infer U extends unknown> ? U : never;\n"
  t.Run("mapped", func(t *testing.T) { assertRuleSkipsSource(t, rule, mapped) })
  t.Run("inferred", func(t *testing.T) { assertRuleSkipsSource(t, rule, inferred) })
  t.Run("declared", func(t *testing.T) {
    assertFixSnapshot(
      t,
      rule,
      mapped+inferred+"export type Same<T extends unknown> = T;\n",
      mapped+inferred+"export type Same<T> = T;\n",
    )
  })
}
