package evidence

import (
  "testing"
)

/**
 * Verifies no TypeScript unit is offered as its own entry.
 *
 * TypeScript's language service already lists exactly the symbols in scope at
 * the cursor. A corpus built once per Program cannot know that scope, so an
 * entry per symbol would duplicate a correct list with a worse one — and would
 * survive as a stale suggestion after the symbol moved.
 *
 *  1. Satisfy a graph citing a real exported type.
 *  2. Take the published corpus.
 *  3. Assert no hint inserts the selected type's name.
 *
 * @evidence contracts/testing.md#behavioral-verification runGraphHints evaluates a passing graph that cites ISale. The corpus must hold the `{@link ` route and no hint that inserts ISale.
 * @evidence contracts/testing.md#independent-expectations Symbol completion belongs to the TypeScript language service, so the corpus routes into it and must not repeat the cited name.
 * @evidence contracts/testing.md#distinguishing-cases The fixture selects one exported type and supplies a valid imported citation. The route shows that the corpus is not empty; TestHintsRouteIntoTypeScriptCompletion owns its form.
 * @evidence contracts/testing.md#execution-ownership TestHintsOfferNoTypeScriptSymbols is the Go unit entry discovered beside the native package. Its runGraphHints fixture executes Check and the simulated passing gate before Hints in the same process; it does not launch an editor, LSP host or native artifact.
 */
func TestHintsOfferNoTypeScriptSymbols(t *testing.T) {
  hints, messages := runGraphHints(t, map[string]string{
    "src/ledger.ts": hintsSatisfiedLedger,
    "src/sale.ts":   "export interface ISale {\n  price: number;\n}\n",
  }, hintsTypeScriptConfig)
  assertNoProblems(t, messages)
  if !contains(targetInserts(hints), "{@link ") {
    t.Fatal("the corpus must hold the route into TypeScript completion")
  }
  for _, hint := range hints {
    if hint.Insert == "ISale" {
      t.Fatal("a TypeScript symbol must not be offered as its own entry")
    }
  }
}
