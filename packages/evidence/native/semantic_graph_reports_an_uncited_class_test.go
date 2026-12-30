package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies graph reports an uncited class.
 *
 * The class exists and is documented, distinguishing missing evidence from a missing host or documentation failure; its price field is outside type selection.
 *
 * 1. graphRule.Check reports the Sale reference heading when the selected class has descriptive JSDoc but no evidence citation.
 * 2. Literal docs/subject.md#sale is an independently authored obligation; ordinary prose cannot count as an acknowledgment.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check reports exactly the Sale reference heading when the selected class has descriptive JSDoc without a citation, and clears cleanly when the class cites docs/subject.md#sale.
 * @evidence contracts/testing.md#independent-expectations Literal docs/subject.md#sale is an independently authored obligation; ordinary prose must produce exactly 1 missing acknowledgement, while adding the citation must produce 0 findings.
 * @evidence contracts/testing.md#distinguishing-cases The uncited documented class contrasts directly with its cited twin; the class's price field stays outside type selection so exact finding counts remain 1 and 0.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticGraphReportsAnUncitedClass owns these assertions. runIndexRule parses Sale.ts and calls graphRule.Check with the type-only host selector and h2 Markdown reference for both uncited and cited forms.
 */
func TestEvidenceSemanticGraphReportsAnUncitedClass(t *testing.T) {
  const config = `{"claims":[{"type":"typescript","files":["src/Sale.ts"],"symbol":"type","reference":{"type":"markdown","files":["docs/subject.md"],"symbol":"h2"}}]}`
  files := map[string]string{
    "docs/subject.md": "## Sale {#sale}\n\nA sale offered to a customer.\n",
    "src/Sale.ts":     "/** A sale offered to a customer. */\nexport class Sale {\n  public readonly price: number = 0;\n}\n",
  }
  messages := runIndexRule(t, files, config)
  if len(messages) != 1 || !strings.Contains(messages[0], "Missing acknowledgement for 'docs/subject.md#sale'") {
    t.Fatalf("expected exactly one missing Sale acknowledgement, got %d: %v", len(messages), messages)
  }

  cited := map[string]string{
    "docs/subject.md": files["docs/subject.md"],
    "src/Sale.ts":     "/**\n * A sale offered to a customer.\n *\n * @evidence docs/subject.md#sale Models the customer sale.\n */\nexport class Sale {\n  public readonly price: number = 0;\n}\n",
  }
  assertNoProblems(t, runIndexRule(t, cited, config))
}
