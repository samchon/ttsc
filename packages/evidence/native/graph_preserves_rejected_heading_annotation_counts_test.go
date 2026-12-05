package evidence

import "testing"

/**
 * Verifies two rejected heading annotations retain their separate obligations.
 *
 *  1. Select a TypeScript function and Markdown heading over one requirement.
 *  2. Give the function a targetless heading and the document an example-only reason.
 *  3. Require two malformed reports, the unreadable H5, and two owed targets.
 *
 * @evidence contracts/testing.md#behavioral-verification The native graph rule produces the same distinct malformed and unreadable categories and retains two missing acknowledgements.
 * @evidence contracts/testing.md#independent-expectations The authored targetless and empty-reason headings each fail the declaration grammar. The deep heading has no eligible carrier.
 * @evidence contracts/testing.md#distinguishing-cases Distinct declaration sources produce two findings and independently leave the shared obligation owed twice.
 * @evidence contracts/testing.md#execution-ownership The direct Go test invokes the native graph rule over authored input files without an installed compiler.
 */
func TestGraphPreservesRejectedHeadingAnnotationCounts(t *testing.T) {
  messages := runIndexRule(t, map[string]string{
    "docs/rules.md": "## Rule {#rule}\n\nCharge once.\n",
    "docs/notes.md": "# Notes\n\n## Billing {#billing}\n\n" +
      "### @evidence docs/rules.md#rule\n\n~~~text\nAn example supplies no reason.\n~~~\n\n" +
      "## Archive {#archive}\n\n##### @evidence docs/rules.md#rule A deep heading carries nothing.\n",
    "src/charge.ts": `/**
 * Charges one order.
 *
 * ## @evidence
 *
 * The explanation cannot supply the target.
 */
export function charge(): void {}
`,
  }, `{"claims":[
    {"type":"typescript","files":["src/charge.ts"],"symbol":"function",
     "reference":{"type":"markdown","files":["docs/rules.md"],"symbol":"h2"}},
    {"type":"markdown","files":["docs/notes.md"],"symbol":"h2",
     "reference":{"type":"markdown","files":["docs/rules.md"],"symbol":"h2"}}
  ]}`)
  if count := countProblemsContaining(messages, "Malformed @evidence declaration at "); count != 2 {
    t.Errorf("both bad declarations must remain visible, got %d: %v", count, messages)
  }
  assertProblemContains(t, messages, "heading of the document itself, and this heading is neither")
  if count := countProblemsContaining(messages, "Missing acknowledgement for 'docs/rules.md#rule'"); count != 2 {
    t.Errorf("both claims must still owe the rule, got %d: %v", count, messages)
  }
}
