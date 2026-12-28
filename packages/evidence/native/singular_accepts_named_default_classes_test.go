package evidence

import (
  "testing"
)

/**
 * Verifies a named default class keeps its declared name.
 *
 * The negative twin of TestSingularReportsAnonymousDefaultClasses: the branch must key on the
 * missing name, never on the default modifier, or every named default export
 * becomes a violation.
 *
 *  1. Default-export a named class.
 *  2. Run the rule against a file of that name.
 *  3. Assert silence.
 *  4. Run it against a file of another name, and assert the class name is demanded.
 *
 * @evidence contracts/testing.md#behavioral-verification The rule judges a parsed source file, and the unit reads the problems it reports. A rule that took the class for an anonymous one, or for one named `default`, would report one for src/Service.ts. In src/Worker.ts the same source has exactly one, which asks for the name `Service`.
 * @evidence contracts/testing.md#independent-expectations ECMAScript binds `Service` in the module although the export is called `default`, so the file declares one symbol of its own name, which is what the rule asks for.
 * @evidence contracts/testing.md#distinguishing-cases The other file name fails a rule that sees no identity in a default class. Only the class name differs from TestSingularReportsAnonymousDefaultClasses, whose file is reported. A function reaches its name through another declaration kind and has TestSingularAcceptsNamedDefaultDeclarations.
 * @evidence contracts/testing.md#execution-ownership The rule runs in the test process over a source text and starts no host.
 */
func TestSingularAcceptsNamedDefaultClasses(t *testing.T) {
  const source = `
export default class Service {}
`
  assertNoProblems(t, runSingularRule(t, "src/Service.ts", source))
  assertReported(t, runSingularRule(t, "src/Worker.ts", source), "A file takes the name of its public identity, but 'Worker.ts' declares 'Service'.")
}
