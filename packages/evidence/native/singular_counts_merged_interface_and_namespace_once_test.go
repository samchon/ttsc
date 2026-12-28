package evidence

import (
  "testing"
)

/**
 * Verifies identity counting: a merged interface and namespace of one name stay
 * one identity.
 *
 * This is the form the rule exists to permit. A rule that counted exports would
 * report the everyday `interface` plus `namespace` idiom as two, which is why
 * the counted unit is an identity and why this case, not the single-declaration
 * one, is the anchor of the design.
 *
 *  1. Declare an interface and a namespace of the same exported name.
 *  2. Run the rule against a file named after them.
 *  3. Assert silence.
 *  4. Give the namespace another name, and assert both names are counted.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for the merged pair ISomething, and exactly one finding that counts ISomething at line 2 and IOther at line 5 once the namespace is named IOther.
 * @evidence contracts/testing.md#independent-expectations This is the form the rule exists to permit. A rule that counted exports would report the everyday `interface` plus `namespace` idiom as two, which is why the counted unit is an identity and why this case, not the single-declaration one, is the anchor of the design. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two sources differ by the name of the namespace. A rule that counts exports fails the first, and a rule that counts no namespace fails the second.
 * @evidence contracts/testing.md#execution-ownership TestSingularCountsMergedInterfaceAndNamespaceOnce runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularCountsMergedInterfaceAndNamespaceOnce(t *testing.T) {
  assertNoProblems(t, runSingularRule(t, "src/ISomething.ts", `
export interface ISomething {
  id: string;
}
export namespace ISomething {
  export interface ICreate {
    id: string;
  }
}
`))
  assertReported(t, runSingularRule(t, "src/ISomething.ts", `
export interface ISomething {
  id: string;
}
export namespace IOther {
  export interface ICreate {
    id: string;
  }
}
`), "A file declares exactly one public identity, but this one declares 2: 'ISomething' (line 2), 'IOther' (line 5).")
}
