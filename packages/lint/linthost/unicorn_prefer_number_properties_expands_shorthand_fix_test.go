package linthost

import (
  "testing"
)

// TestUnicornPreferNumberPropertiesExpandsShorthandFix verifies that the fix
// of a shorthand property writes the key and the value.
//
// `{ parseInt }` is both a key and a reference. Replacing the name alone
// would give `{ Number.parseInt }`, which does not parse.
//
//  1. Fix `{ parseInt }` under the default options.
//  2. Compare the whole source with the authored `{ parseInt: Number.parseInt
//     }`.
//
// @evidence contracts/testing.md#behavioral-verification The actual fix pipeline expands an object shorthand while preserving its original property key and replacing only the global value reference.
// @evidence contracts/testing.md#independent-expectations JavaScript object semantics require retaining the authored key when its value becomes a member expression; the full-source literal independently establishes that distinction.
// @evidence contracts/testing.md#distinguishing-cases The full-source shorthand transform must retain parseInt as the property key and use Number.parseInt only as its value.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreferNumberPropertiesExpandsShorthandFix owns this literal shorthand fixture as a discoverable Go unit entry; checker and rule/fix operations execute in the shared process without installing a consumer, building a native producer or starting a product host.
func TestUnicornPreferNumberPropertiesExpandsShorthandFix(t *testing.T) {
  assertFixSnapshot(
    t,
    unicornPreferNumberPropertiesRuleName,
    "export {};\nconst o = { parseInt };\nvoid o;\n",
    "export {};\nconst o = { parseInt: Number.parseInt };\nvoid o;\n",
  )
}
