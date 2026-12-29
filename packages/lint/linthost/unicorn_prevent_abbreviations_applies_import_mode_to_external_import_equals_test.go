package linthost

import (
  "testing"
)

// TestUnicornPreventAbbreviationsAppliesImportModeToExternalImportEquals
// verifies that `import x = require("…")` follows the option for default and
// namespace imports.
//
// This form binds the whole module as a namespace import does, so the same
// option has to decide it.
//
//  1. Fix such an import of `./local` under the defaults.
//  2. Compare the output with the authored rename.
//  3. Turn `checkDefaultAndNamespaceImports` off and require silence.
//
// @evidence contracts/testing.md#behavioral-verification The fixer checks the relative require-based import-equals rename and the disabled-mode clean counterpart.
// @evidence contracts/testing.md#independent-expectations TypeScript external-module-reference syntax (import alias = require(...)) follows the default/namespace import control; this fixture uses the relative module ./local, not an external package.
// @evidence contracts/testing.md#distinguishing-cases Internal require alias changes by default but remains clean when its import checking is disabled.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreventAbbreviationsAppliesImportModeToExternalImportEquals owns its explicit variants and named subcases where present as a discoverable Go unit entry; Checker-backed rule snapshots and actual disk fix application run in the shared Go process with isolated authored fixture files; no installed consumer, native producer or product child host runs.
func TestUnicornPreventAbbreviationsAppliesImportModeToExternalImportEquals(t *testing.T) {
  source := "import err = require(\"./local\");\nvoid err;\n"
  assertFixSnapshot(
    t,
    unicornPreventAbbreviationsRuleName,
    source,
    "import error = require(\"./local\");\nvoid error;\n",
  )
  assertRuleSkipsSourceWithOptions(
    t,
    unicornPreventAbbreviationsRuleName,
    source,
    `{"checkDefaultAndNamespaceImports":false}`,
  )
}
