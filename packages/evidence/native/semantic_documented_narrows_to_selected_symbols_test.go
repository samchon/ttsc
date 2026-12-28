package evidence

import "testing"

/**
 * Verifies documented narrows to selected symbols.
 *
 * Requiring JSDoc on every type but not on every helper is a common policy, so
 * the selection has to govern which exports are reported. A selector that is
 * ignored reports the property and the function under every option.
 *
 * 1. Leave a function and an interface property undocumented under a documented
 *    interface.
 * 2. Select types and require silence, then select functions and require only
 *    the function.
 * 3. Select nothing and require both.
 *
 * @evidence contracts/testing.md#behavioral-verification documentedRule.Check accepts the documented ISale under `{"symbol":"type"}`, reports only `total` under `{"symbol":"function"}`, and reports `total` and `ISale.price` under the default selection.
 * @evidence contracts/testing.md#independent-expectations The fixture documents the interface alone, so each selection owes exactly the undocumented exports of its own kinds. The names are literals.
 * @evidence contracts/testing.md#distinguishing-cases One source under three selections. An ignored selector fails the first two, and a rule that reports nothing fails the last two.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticDocumentedNarrowsToSelectedSymbols owns these assertions. runDocumentedRule calls documentedRule.Check directly in three named subcases.
 */
func TestEvidenceSemanticDocumentedNarrowsToSelectedSymbols(t *testing.T) {
  const source = "/** A sale offered to a customer. */\nexport interface ISale {\n  price: number;\n}\n\nexport function total(sale: ISale): number {\n  return sale.price;\n}\n"
  t.Run("selected_type", func(t *testing.T) {
    assertNoProblems(t, runDocumentedRule(t, "src/ISale.ts", source, `{"symbol":"type"}`))
  })
  t.Run("selected_function", func(t *testing.T) {
    assertReported(t, runDocumentedRule(t, "src/ISale.ts", source, `{"symbol":"function"}`), "Missing JSDoc on exported function 'total'")
  })
  t.Run("default_selection", func(t *testing.T) {
    messages := runDocumentedRule(t, "src/ISale.ts", source, "")
    if len(messages) != 2 {
      t.Fatalf("the default selection must report the function and the property: %v", messages)
    }
    assertProblemContains(t, messages, "Missing JSDoc on exported function 'total'")
    assertProblemContains(t, messages, "Missing JSDoc on exported property 'ISale.price'")
  })
}
