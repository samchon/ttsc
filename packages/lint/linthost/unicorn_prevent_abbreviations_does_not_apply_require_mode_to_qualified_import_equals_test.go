package linthost

import (
  "testing"
)

// TestUnicornPreventAbbreviationsDoesNotApplyRequireModeToQualifiedImportEquals
// verifies that `import x = A.b` is checked although the import options are
// off.
//
// This form names a member of a namespace and imports no module, so the
// import options do not concern it.
//
//  1. Fix `import err = Source.err` with `checkDefaultAndNamespaceImports`
//     off.
//  2. Compare the output with the authored rename of the alias alone.
//
// @evidence contracts/testing.md#behavioral-verification Actual fix execution compares qualified import-equals with its authored local alias rename.
// @evidence contracts/testing.md#independent-expectations A qualified namespace alias is not an external require import, independently avoiding the disabled require-import exemption.
// @evidence contracts/testing.md#distinguishing-cases Source.err stays the qualified target while the local err alias/use become error.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreventAbbreviationsDoesNotApplyRequireModeToQualifiedImportEquals owns its explicit variants and named subcases where present as a discoverable Go unit entry; Checker-backed rule snapshots and actual disk fix application run in the shared Go process with isolated authored fixture files; no installed consumer, native producer or product child host runs.
func TestUnicornPreventAbbreviationsDoesNotApplyRequireModeToQualifiedImportEquals(t *testing.T) {
  source := "namespace Source {\n  export const err = new Error();\n}\nimport err = Source.err;\nvoid err;\n"
  assertFixSnapshotWithOptions(
    t,
    unicornPreventAbbreviationsRuleName,
    source,
    `{"checkDefaultAndNamespaceImports":false}`,
    "namespace Source {\n  export const err = new Error();\n}\nimport error = Source.err;\nvoid error;\n",
  )
}
