package evidence

import (
  "testing"
)

/**
 * Verifies an alias of an imported binding is a re-export, not an identity.
 *
 * The declaration lives in the other module, so this file owns nothing. A rule
 * keyed on the export list alone would count it and demand the file be renamed
 * after someone else's declaration.
 *
 *  1. Import a binding and re-expose it under a new name.
 *  2. Run the rule against a file named after neither.
 *  3. Assert silence.
 *  4. Declare the binding here instead, and assert its new name is demanded.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for an imported alpha exported as Renamed and as the default, and exactly one finding, which names facade.ts and Renamed, once this file declares alpha itself.
 * @evidence contracts/testing.md#independent-expectations The declaration lives in the other module, so this file owns nothing. A rule keyed on the export list alone would count it and demand the file be renamed after someone else's declaration. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two sources share their exports and differ by where alpha is declared. A rule that counts every export list fails the first, and a rule that reads none fails the second.
 * @evidence contracts/testing.md#execution-ownership TestSingularIgnoresAliasesOfImportedBindings runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularIgnoresAliasesOfImportedBindings(t *testing.T) {
  const exports = `
export { alpha as Renamed };
export default alpha;
`
  assertNoProblems(t, runSingularRule(t, "src/facade.ts", `
import { alpha } from "./alpha";`+exports))
  assertReported(t, runSingularRule(t, "src/facade.ts", `
const alpha = 1;`+exports), "A file takes the name of its public identity, but 'facade.ts' declares 'Renamed'.")
}
