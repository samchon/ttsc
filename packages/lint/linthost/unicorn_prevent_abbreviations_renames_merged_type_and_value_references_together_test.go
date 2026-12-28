package linthost

import (
  "testing"
)

// TestUnicornPreventAbbreviationsRenamesMergedTypeAndValueReferencesTogether
// verifies that an interface and a constant of one name are renamed as one
// binding.
//
// The two share the name in the type and the value space. Renaming one of
// them would part a type from its value.
//
//  1. Fix an interface and a constant `Prop` that are exported as default.
//  2. Compare the whole output with the authored one.
//
// @evidence contracts/testing.md#behavioral-verification Actual fix execution compares an authored merged interface/value/default-export output.
// @evidence contracts/testing.md#independent-expectations A merged type/value declaration independently shares one identity and must rename both namespaces consistently.
// @evidence contracts/testing.md#distinguishing-cases Interface, const annotation/value and default export Prop all become Property.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreventAbbreviationsRenamesMergedTypeAndValueReferencesTogether owns its explicit variants and named subcases where present as a discoverable Go unit entry; Checker-backed rule snapshots and actual disk fix application run in the shared Go process with isolated authored fixture files; no installed consumer, native producer or product child host runs.
func TestUnicornPreventAbbreviationsRenamesMergedTypeAndValueReferencesTogether(t *testing.T) {
  source := "interface Prop {\n  id: number;\n}\nconst Prop: Prop = { id: 1 };\nexport default Prop;\n"
  assertFixSnapshot(
    t,
    unicornPreventAbbreviationsRuleName,
    source,
    "interface Property {\n  id: number;\n}\nconst Property: Property = { id: 1 };\nexport default Property;\n",
  )
}
