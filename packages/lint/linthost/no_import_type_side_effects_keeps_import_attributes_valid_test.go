package linthost

import "testing"

// TestNoImportTypeSideEffectsKeepsImportAttributesValid verifies that
// `typescript/no-import-type-side-effects` offers `import type` only where the
// compiler accepts it beside the import attributes.
//
// "Import attributes cannot be used with type-only imports or exports" refuses
// `import type { A } from "./a.json" with { type: "json" }`. A lone
// `resolution-mode` is the exception, and there the type-only form is the only
// valid one.
//
//  1. Assert an import with `type: "json"` is reported without any edit.
//  2. Assert a second attribute beside `resolution-mode` withholds the edit too.
//  3. Assert a lone `resolution-mode` import is still rewritten.
//
// @evidence contracts/testing.md#behavioral-verification The rule reports every import, and hoists the modifier only where the attributes admit a type-only clause.
// @evidence contracts/testing.md#independent-expectations The compiler's checkImportAttributes decides which attributes a type-only import may carry, and the authored output states the one accepted rewrite.
// @evidence contracts/testing.md#distinguishing-cases A foreign attribute and a pair of attributes stand against the lone resolution-mode attribute.
// @evidence contracts/testing.md#execution-ownership TestNoImportTypeSideEffectsKeepsImportAttributesValid runs assertReportOnlySnapshot and assertFixSnapshot in process on sources held in memory.
func TestNoImportTypeSideEffectsKeepsImportAttributesValid(t *testing.T) {
  const rule = "typescript/no-import-type-side-effects"
  t.Run("json", func(t *testing.T) {
    assertReportOnlySnapshot(
      t,
      rule,
      "import { type A } from \"./a.json\" with { type: \"json\" };\nexport type B = A;\n",
    )
  })
  t.Run("pair", func(t *testing.T) {
    assertReportOnlySnapshot(
      t,
      rule,
      "import { type A } from \"./a\" with { \"resolution-mode\": \"import\", type: \"json\" };\nexport type B = A;\n",
    )
  })
  t.Run("resolution-mode", func(t *testing.T) {
    assertFixSnapshot(
      t,
      rule,
      "import { type A } from \"./a\" with { \"resolution-mode\": \"import\" };\nexport type B = A;\n",
      "import type { A } from \"./a\" with { \"resolution-mode\": \"import\" };\nexport type B = A;\n",
    )
  })
}
