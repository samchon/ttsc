package linthost

import (
  "testing"
)

// TestUnicornPreferNumberPropertiesAutofixesIsNaNWithNumberArgument verifies
// that `isNaN` is fixed automatically when its only argument is a number.
//
// `isNaN` converts its argument and `Number.isNaN` does not, so the two agree
// only on a number. Everywhere else the rule may only suggest.
//
//  1. Fix `isNaN(0)` under the default options.
//  2. Compare the whole source with the authored `Number.isNaN(0)`.
//
// @evidence contracts/testing.md#behavioral-verification The actual checker-backed fixer rewrites isNaN when its argument is provably numeric and compares the full authored source.
// @evidence contracts/testing.md#independent-expectations Global and Number.isNaN agree for number inputs; that independent semantic premise permits an automatic callee replacement.
// @evidence contracts/testing.md#distinguishing-cases The numeric argument owns the safe automatic edit; SuggestsUnsafeIsNaN owns an any-typed argument where coercion equivalence is not established.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreferNumberPropertiesAutofixesIsNaNWithNumberArgument owns this literal numeric-argument fixture as a discoverable Go unit entry; checker and rule/fix operations execute in the shared process without installing a consumer, building a native producer or starting a product host.
func TestUnicornPreferNumberPropertiesAutofixesIsNaNWithNumberArgument(t *testing.T) {
  assertFixSnapshot(
    t,
    unicornPreferNumberPropertiesRuleName,
    "export {};\nvoid isNaN(0);\n",
    "export {};\nvoid Number.isNaN(0);\n",
  )
}
