package evidence

import (
  "testing"
)

/**
 * Verifies a named default declaration keeps its declared name.
 *
 * `export default function handler() {}` exposes only `default`, but the
 * declaration is named, so the file is the file of `handler`, the negative
 * twin that keeps the anonymous branch from swallowing named declarations.
 *
 *  1. Default-export a named function declaration.
 *  2. Run the rule against a file of that name.
 *  3. Assert silence.
 *
 * @evidence contracts/testing.md#behavioral-verification The rule judges a parsed source file, and the unit reads the problems it reports. A rule that took the function for an anonymous one, or for one named `default`, would report one here.
 * @evidence contracts/testing.md#independent-expectations ECMAScript binds `handler` in the module although the export is called `default`, so the file declares one symbol of its own name, which is what the rule asks for.
 * @evidence contracts/testing.md#distinguishing-cases The function has a name, which the reported anonymous default functions lack. A class is another declaration kind and has TestSingularAcceptsNamedDefaultClasses.
 * @evidence contracts/testing.md#execution-ownership The rule runs in the test process over a source text and starts no host.
 */
func TestSingularAcceptsNamedDefaultDeclarations(t *testing.T) {
  assertNoProblems(t, runSingularRule(t, "src/handler.ts", `
export default function handler(): void {}
`))
}
