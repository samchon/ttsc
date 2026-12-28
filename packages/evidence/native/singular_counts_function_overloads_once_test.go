package evidence

import (
  "testing"
)

/**
 * Verifies identity counting across overloads: several signatures of one
 * function are one identity.
 *
 * Overload signatures are separate FunctionDeclaration nodes sharing a name, so
 * a per-declaration counter reports a three-signature function as three
 * identities.
 *
 *  1. Declare two overload signatures and their implementation.
 *  2. Run the rule against a file named after the function.
 *  3. Assert silence.
 *  4. Give one signature another name, and assert both names are counted.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for three declarations named format, and exactly one finding that counts format at line 2 and render at line 3 once the second signature is named render.
 * @evidence contracts/testing.md#independent-expectations Overload signatures are separate FunctionDeclaration nodes sharing a name, so a per-declaration counter reports a three-signature function as three identities. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two sources differ by the name of one signature. A rule that counts declarations fails the first, and a rule that counts no signature fails the second.
 * @evidence contracts/testing.md#execution-ownership TestSingularCountsFunctionOverloadsOnce runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularCountsFunctionOverloadsOnce(t *testing.T) {
  assertNoProblems(t, runSingularRule(t, "src/format.ts", `
export function format(value: string): string;
export function format(value: number): string;
export function format(value: string | number): string {
  return String(value);
}
`))
  assertReported(t, runSingularRule(t, "src/format.ts", `
export function format(value: string): string;
export function render(value: number): string;
export function format(value: string | number): string {
  return String(value);
}
`), "A file declares exactly one public identity, but this one declares 2: 'format' (line 2), 'render' (line 3).")
}
