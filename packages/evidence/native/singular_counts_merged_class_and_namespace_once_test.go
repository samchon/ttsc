package evidence

import (
  "testing"
)

/**
 * Verifies identity counting across declaration spaces: a class merged with a
 * namespace of the same name is one identity.
 *
 * A class occupies both the type and value space, so a counter keyed on
 * declaration kind rather than on name would double it the moment a namespace
 * joins.
 *
 *  1. Declare an exported class and its companion namespace.
 *  2. Run the rule against a file named after them.
 *  3. Assert silence.
 *  4. Give the namespace another name, and assert both names are counted.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for the merged pair Something, and exactly one finding that counts Something at line 2 and Other at line 3 once the namespace is named Other.
 * @evidence contracts/testing.md#independent-expectations A class occupies both the type and value space, so a counter keyed on declaration kind rather than on name would double it the moment a namespace joins. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two sources differ by the name of the namespace. A rule that counts declarations fails the first, and a rule that counts no namespace fails the second.
 * @evidence contracts/testing.md#execution-ownership TestSingularCountsMergedClassAndNamespaceOnce runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularCountsMergedClassAndNamespaceOnce(t *testing.T) {
  assertNoProblems(t, runSingularRule(t, "src/Something.ts", `
export class Something {}
export namespace Something {
  export const version: string = "1";
}
`))
  assertReported(t, runSingularRule(t, "src/Something.ts", `
export class Something {}
export namespace Other {
  export const version: string = "1";
}
`), "A file declares exactly one public identity, but this one declares 2: 'Something' (line 2), 'Other' (line 3).")
}
