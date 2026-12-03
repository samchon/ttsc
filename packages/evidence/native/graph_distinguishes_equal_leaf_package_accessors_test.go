package evidence

import "testing"

/**
 * Verifies equal operation names retain distinct package accessor paths.
 *
 *  1. Install two namespace declarations of get in one authored package.
 *  2. Acknowledge the health operation and require the reviews operation with its repair.
 *  3. Acknowledge both full paths and require a complete graph.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule reaches the actual package resolver and graph rule. One citation owes exactly functional.reviews.get with both acknowledgement options. The second path yields no diagnostic.
 * @evidence contracts/testing.md#independent-expectations The two independently declared get functions have different namespace addresses. The authored health citation grants only its own address.
 * @evidence contracts/testing.md#distinguishing-cases Partial and complete coverage distinguish namespace-aware identity from equal-leaf collapse. The missing repair retains both available acknowledgement routes.
 * @evidence contracts/testing.md#execution-ownership This selectable Go unit uses the native graph rule and prepared declaration files in one process. It does not install packages or start a compiler host.
 */
func TestGraphDistinguishesEqualLeafPackageAccessors(t *testing.T) {
  files := nestedAccessorPackage()
  files["node_modules/@org/api/lib/functional/reviews/index.d.ts"] = "export declare function get(): void;\n"
  const config = `{"claims":[{
    "type":"typescript",
    "files":["src/views/**"],
    "symbol":"function",
    "reference":{"type":"typescript","package":"@org/api","symbol":"function"}
  }]}`

  missing := runIndexRule(t, files, config)
  assertProblemContains(t, missing, "Missing acknowledgement for 'functional.reviews.get'")
  assertProblemContains(t, missing, "with @evidence on a selected typescript host, building that artifact first when none does, or write @evidenceExclude on an eligible carrier when nothing here owes it.")
  if count := countProblemsContaining(missing, "Missing acknowledgement"); count != 1 {
    t.Fatalf("exactly the uncited accessor must be owed, got %d: %v", count, missing)
  }

  files["src/views/review.ts"] = `import type * as api from "@org/api";
  /** @evidence {@link api.functional.reviews.get} Renders the review operation. */
  export function review(): void {}
`
  assertNoProblems(t, runIndexRule(t, files, config))
}
